import { describe, expect, it } from "vitest";
import { handleHttpRequest } from "../src/api.ts";
import { sha256Hex, signPayload } from "../src/auth/oidc.ts";
import type { Env, HomeInfraView, SharedSpaceSummaryItem } from "../src/types.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

async function issueSignedSession(
  env: Env,
  user: { sub: string; email: string; name: string; role: string; segment?: string },
): Promise<string> {
  const sid = `sid-${user.sub}-${Math.random().toString(36).slice(2, 8)}`;
  const sessionHash = await sha256Hex(sid);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expSec = Math.floor(nowMs / 1000) + 3600;
  const expiresAt = new Date(expSec * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, null, ?7, ?8)`,
  )
    .bind(sessionHash, user.sub, user.email, user.name, user.role, user.email, nowIso, expiresAt)
    .run();

  const signed = await signPayload(
    env.SESSION_SECRET,
    JSON.stringify({
      v: 1,
      sid,
      sub: user.sub,
      email: user.email,
      name: user.name,
      role: user.role,
      ...(user.segment ? { segment: user.segment } : {}),
      notificationEmail: user.email,
      notificationEmailVerified: true,
      exp: expSec,
      d1Persisted: true,
    }),
  );
  return `opl_status_sid=${encodeURIComponent(signed)}`;
}

describe("Five-Mode Status Spaces: Public (View/Admin), Shared Multi-Member (View/Admin), and Personal Self-Managed", () => {
  it("enforces strict boundaries across public ops admin, delegated lab space admin, internal viewers, and external commercial customers", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "shared-space-vault-master-secret-32chars!!",
    });

    // 1. Platform Ops Admin (Mode 2 on public dashboard + can create shared spaces)
    const piCookie = await issueSignedSession(env, {
      sub: "1",
      email: "pi@lab.example.org",
      name: "Lab PI",
      role: "admin",
    });

    // 2. Delegated Lab Compute Maintainer (non-admin on public dashboard -> Mode 1, but Mode 4 on lab-compute!)
    const maintainerCookie = await issueSignedSession(env, {
      sub: "2",
      email: "senior-student@mail.example.net",
      name: "Senior Maintainer",
      role: "user",
    });

    // 3. Internal Lab Member by domain (Mode 3 Viewer on lab-compute)
    const domainStudentCookie = await issueSignedSession(env, {
      sub: "3",
      email: "phd1@lab.example.org",
      name: "PhD Domain Member",
      role: "user",
    });

    // 4. Internal Lab Member by OIDC internal_staff segment using personal mailbox (Mode 3 Viewer on lab-compute)
    const segmentStudentCookie = await issueSignedSession(env, {
      sub: "4",
      email: "postdoc@personal-mail.example.net",
      name: "Postdoc Segment Member",
      role: "user",
      segment: "internal_staff",
    });

    // 5. External Commercial Customer (Mode 1 on public + Mode 5 own private space, ZERO visibility into lab-compute!)
    const externalCustomerCookie = await issueSignedSession(env, {
      sub: "5",
      email: "buyer@client-corp.example.com",
      name: "Commercial Customer",
      role: "user",
      segment: "external_commercial",
    });

    // Non-platform-admin cannot create a new shared space by default
    const deniedCreate = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: maintainerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          slug: "unauthorized-space",
          name: "Unauthorized Space",
        }),
      }),
      env,
    );
    expect(deniedCreate.status).toBe(403);

    // Platform Admin creates "课题组计算资源" (/spaces/lab-compute) and delegates Space Admin to senior-student
    const createResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: piCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          slug: "lab-compute",
          name: "课题组计算资源",
          description: "4090 / Mac Studio 算力集群与共享存储实时负载",
          visibilityMode: "internal_members",
          viewerDomains: ["lab.example.org"],
          hideIpForViewers: true,
          adminEmails: ["senior-student@mail.example.net"],
        }),
      }),
      env,
    );
    expect(createResp.status).toBe(201);

    // Delegated Lab Maintainer still CANNOT access global cloud billing or /api/admin/* (Public Ops decoupled!)
    const maintainerPublicStatus = await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: maintainerCookie } }),
        env,
      )
    ).json() as { isAdmin: boolean; billing?: unknown; hosts?: unknown; sharedSpaces: SharedSpaceSummaryItem[] };
    expect(maintainerPublicStatus.isAdmin).toBe(false);
    expect(maintainerPublicStatus.billing).toBeUndefined();
    expect(maintainerPublicStatus.hosts).toBeUndefined();
    expect(maintainerPublicStatus.sharedSpaces.map((s) => `${s.slug}:${s.myRole}`)).toEqual([
      "lab-compute:admin",
    ]);

    const maintainerAdminRoute = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/admin/alerts`, { headers: { Cookie: maintainerCookie } }),
      env,
    );
    expect(maintainerAdminRoute.status).toBe(403);

    // Delegated Lab Maintainer mints an opls_ ingest token bound to space:lab-compute and pushes GPU node telemetry
    const tokenResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/tokens`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: maintainerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ label: "lab-4090-01" }),
      }),
      env,
    );
    expect(tokenResp.status).toBe(200);
    const { token: labIngestToken } = (await tokenResp.json()) as { token: string };
    expect(labIngestToken.startsWith("opls_")).toBe(true);

    const ingestResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${labIngestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "lab-4090-01",
          collectedAt: "2026-12-11T07:00:00Z",
          localNodes: [
            {
              id: "gpu-4090-01",
              name: "主力算力工作站 4090-01",
              category: "pve",
              ip: "10.20.0.11",
              ok: true,
              state: "operational",
              summary: "GPU 空闲 · 内存 32%",
              metrics: {
                管理地址: "10.20.0.11",
                显存空闲: "46 / 48 GiB",
              },
            },
          ],
          sites: [
            {
              id: "lab-main",
              name: "Lab-Compute",
              model: "10GbE Spine",
              connected: true,
              state: "operational",
              deviceTotal: 1,
              deviceOnline: 1,
              coreDevices: [],
              devices: [],
            },
          ],
          backups: [],
          pveHosts: [
            {
              id: "gpu-4090-01",
              nodeId: "gpu-4090-01",
              hostName: "lab-4090-01",
              displayName: "主力算力工作站 4090-01",
              roleLabel: "训练节点",
              ip: "10.20.0.11",
              isCollector: true,
              ok: true,
              state: "operational",
              cpuPct: 18.5,
              load1: 1.4,
              load5: 1.2,
              load15: 1.0,
              memAvailMib: 90000,
              memTotalMib: 131072,
              diskUsedPct: 44.0,
            },
          ],
        }),
      }),
      env,
    );
    expect(ingestResp.status).toBe(200);
    const ingestJson = (await ingestResp.json()) as { tenantSub: string };
    expect(ingestJson.tenantSub).toBe("space:lab-compute");

    // External Commercial Customer sees ZERO shared spaces in /api/status and gets 403 on /api/spaces/lab-compute
    const customerStatus = await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: externalCustomerCookie } }),
        env,
      )
    ).json() as { sharedSpaces: SharedSpaceSummaryItem[] };
    expect(customerStatus.sharedSpaces).toEqual([]);

    const customerForbidden = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, {
        headers: { Cookie: externalCustomerCookie },
      }),
      env,
    );
    expect(customerForbidden.status).toBe(403);

    // Both domain-matched student and OIDC internal_staff postdoc get Mode 3 Read-Only Viewer access
    for (const viewerCookie of [domainStudentCookie, segmentStudentCookie]) {
      const viewerStatus = await (
        await handleHttpRequest(
          new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: viewerCookie } }),
          env,
        )
      ).json() as { sharedSpaces: SharedSpaceSummaryItem[] };
      expect(viewerStatus.sharedSpaces.map((s) => `${s.slug}:${s.myRole}`)).toEqual([
        "lab-compute:viewer",
      ]);

      const viewerSpaceResp = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, {
          headers: { Cookie: viewerCookie },
        }),
        env,
      );
      expect(viewerSpaceResp.status).toBe(200);
      const { spaceView } = (await viewerSpaceResp.json()) as { spaceView: HomeInfraView };
      expect(spaceView.sharedSpace?.myRole).toBe("viewer");
      expect(spaceView.sharedSpace?.canManage).toBe(false);
      // Tokens, member emails, and raw LAN IPs are physically stripped on the server
      expect(spaceView.tenantSpace).toBeUndefined();
      expect(spaceView.sharedSpace?.members).toBeUndefined();
      expect(spaceView.snapshot?.localNodes[0]?.ip).toBe("已隐藏");
      expect(spaceView.snapshot?.localNodes[0]?.metrics?.["管理地址"]).toBeUndefined();
      expect(spaceView.snapshot?.localNodes[0]?.metrics?.["显存空闲"]).toBe("46 / 48 GiB");
      expect(spaceView.snapshot?.pveHosts?.[0]?.ip).toBe("已隐藏");

      // Viewer cannot mint tokens or mutate settings
      const viewerMintAttempt = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/tokens`, {
          method: "POST",
          headers: {
            Origin: env.APP_ORIGIN,
            Cookie: viewerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ label: "rogue-token" }),
        }),
        env,
      );
      expect(viewerMintAttempt.status).toBe(403);
    }

    // Delegated Lab Maintainer turns OFF hideIpForViewers so lab members can see LAN SSH IPs while keeping tokens hidden
    const toggleIpResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, {
        method: "PUT",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: maintainerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ hideIpForViewers: false }),
      }),
      env,
    );
    expect(toggleIpResp.status).toBe(200);

    const viewerAfterUnhide = await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, {
          headers: { Cookie: domainStudentCookie },
        }),
        env,
      )
    ).json() as { spaceView: HomeInfraView };
    expect(viewerAfterUnhide.spaceView.snapshot?.localNodes[0]?.ip).toBe("10.20.0.11");
    expect(viewerAfterUnhide.spaceView.tenantSpace).toBeUndefined();

    // SPA HTML route /spaces/lab-compute returns 200 HTML shell
    const spaHtmlResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/spaces/lab-compute`),
      env,
    );
    expect(spaHtmlResp.status).toBe(200);
    expect(spaHtmlResp.headers.get("Content-Type")).toContain("text/html");
  });
});
