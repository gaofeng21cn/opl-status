import { describe, expect, it } from "vitest";
import { handleHttpRequest } from "../src/api.ts";
import { sha256Hex, signPayload } from "../src/auth/oidc.ts";
import { mergeCollectorSnapshots } from "../src/routes/home-infra.ts";
import { ensureSharedSpacesSchema, getSharedSpaceRecord, retireConfiguredSharedSpaces, seedPresetSharedSpaces } from "../src/tenant/shared-spaces.ts";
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
              ip: "192.0.2.11",
              ok: true,
              state: "operational",
              summary: "GPU 空闲 · 内存 32%",
              metrics: {
                管理地址: "192.0.2.11",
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
              sshCommand: "ssh lab-4090-01",
              serviceSummary: "vLLM 192.0.2.11:8001",
              ip: "192.0.2.11",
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
      expect(spaceView.snapshot?.pveHosts?.[0]?.sshCommand).toBeUndefined();
      expect(spaceView.snapshot?.pveHosts?.[0]?.serviceSummary).toBe("vLLM 已隐藏");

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
    expect(viewerAfterUnhide.spaceView.snapshot?.localNodes[0]?.ip).toBe("192.0.2.11");
    expect(viewerAfterUnhide.spaceView.snapshot?.pveHosts?.[0]?.sshCommand).toBe("ssh lab-4090-01");
    expect(viewerAfterUnhide.spaceView.tenantSpace).toBeUndefined();

    // SPA HTML route /spaces/lab-compute returns 200 HTML shell
    const spaHtmlResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/spaces/lab-compute`),
      env,
    );
    expect(spaHtmlResp.status).toBe(200);
    expect(spaHtmlResp.headers.get("Content-Type")).toContain("text/html");
  });

  it("federates multiple GPU compute nodes into one shared cluster dashboard, marks individual stale hosts offline, and allows Space Admin retirement", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "federated-gpu-vault-master-secret-32chars!",
    });

    const adminCookie = await issueSignedSession(env, {
      sub: "10",
      email: "pi@lab.example.org",
      name: "Lab PI",
      role: "admin",
    });
    const viewerCookie = await issueSignedSession(env, {
      sub: "11",
      email: "student@lab.example.org",
      name: "Lab Student",
      role: "user",
    });

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: adminCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          slug: "lab-compute",
          name: "课题组计算资源",
          visibilityMode: "internal_members",
          viewerDomains: ["lab.example.org"],
          hideIpForViewers: false,
        }),
      }),
      env,
    );

    const { token } = (await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/tokens`, {
          method: "POST",
          headers: {
            Origin: env.APP_ORIGIN,
            Cookie: adminCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ label: "lab-cluster-shared" }),
        }),
        env,
      )
    ).json()) as { token: string };

    const push1 = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "gpu-4090-01",
          collectedAt: new Date().toISOString(),
          localNodes: [
            { id: "lan-gateway", name: "局域网默认网关", category: "gateway", ip: "192.0.2.1", ok: true, state: "operational", summary: "GW" },
            { id: "host-gpu-4090-01", name: "GPU-01 (2x4090)", category: "pve", ip: "192.0.2.11", ok: true, state: "operational", summary: "空闲 2/2" },
          ],
          sites: [{ id: "primary-home", name: "课题组计算资源池", model: "Linux", connected: true, state: "operational", deviceTotal: 2, deviceOnline: 2, coreDevices: [], devices: [] }],
          backups: [],
          pveHosts: [
            {
              id: "host-gpu-4090-01",
              nodeId: "host-gpu-4090-01",
              hostName: "gpu-4090-01",
              displayName: "GPU-01 (2x4090)",
              roleLabel: "训练节点",
              ip: "192.0.2.11",
              ok: true,
              state: "operational",
              load1: 1.1,
              load5: 1.0,
              load15: 0.9,
              memAvailMib: 100000,
              memTotalMib: 131072,
              diskUsedPct: 35,
              gpus: [{ index: 0, name: "RTX 4090", vendor: "nvidia", utilPct: 4, vramUsedMib: 512, vramTotalMib: 24564, tempC: 38, activeProcs: 0 }],
            },
          ],
        }),
      }),
      env,
    );
    expect(push1.status).toBe(200);

    const push2 = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "gpu-a100-02",
          collectedAt: new Date().toISOString(),
          localNodes: [
            { id: "lan-gateway", name: "局域网默认网关", category: "gateway", ip: "192.0.2.1", ok: true, state: "operational", summary: "GW" },
            { id: "host-gpu-a100-02", name: "GPU-02 (4xA100)", category: "pve", ip: "192.0.2.12", ok: true, state: "operational", summary: "高负载" },
          ],
          sites: [{ id: "primary-home", name: "课题组计算资源池", model: "Linux", connected: true, state: "operational", deviceTotal: 2, deviceOnline: 2, coreDevices: [], devices: [] }],
          backups: [],
          pveHosts: [
            {
              id: "host-gpu-a100-02",
              nodeId: "host-gpu-a100-02",
              hostName: "gpu-a100-02",
              displayName: "GPU-02 (4xA100)",
              roleLabel: "大模型预训练",
              ip: "192.0.2.12",
              ok: true,
              state: "operational",
              load1: 8.2,
              load5: 7.5,
              load15: 7.0,
              memAvailMib: 120000,
              memTotalMib: 524288,
              diskUsedPct: 61,
              gpus: [{ index: 0, name: "A100-SXM4-80GB", vendor: "nvidia", utilPct: 96, vramUsedMib: 76000, vramTotalMib: 81920, tempC: 71, activeProcs: 2 }],
            },
          ],
        }),
      }),
      env,
    );
    expect(push2.status).toBe(200);
    const push2Json = (await push2.json()) as { collectorCount: number };
    expect(push2Json.collectorCount).toBe(2);

    const clusterView = (await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, { headers: { Cookie: viewerCookie } }),
        env,
      )
    ).json()) as { spaceView: HomeInfraView };
    expect(clusterView.spaceView.snapshot?.pveHosts?.map((h) => h.hostName)).toEqual([
      "gpu-4090-01",
      "gpu-a100-02",
    ]);
    expect(clusterView.spaceView.snapshot?.pveHosts?.[0]?.gpus?.[0]?.name).toBe("RTX 4090");
    expect(clusterView.spaceView.snapshot?.pveHosts?.[1]?.gpus?.[0]?.name).toBe("A100-SXM4-80GB");
    expect(clusterView.spaceView.snapshot?.localNodes.length).toBe(3);

    const nowMs = Date.parse("2026-12-11T09:00:00Z");
    const partialStale = mergeCollectorSnapshots(
      {
        "gpu-4090-01": {
          collectorHost: "gpu-4090-01",
          receivedAt: "2026-12-11T08:30:00Z",
          payload: {
            collectorHost: "gpu-4090-01",
            collectedAt: "2026-12-11T08:30:00Z",
            localNodes: [{ id: "host-gpu-4090-01", name: "GPU-01", category: "pve", ip: "192.0.2.11", ok: true, state: "operational", summary: "OK" }],
            sites: [],
            backups: [],
            pveHosts: [{ id: "host-gpu-4090-01", nodeId: "host-gpu-4090-01", hostName: "gpu-4090-01", displayName: "GPU-01", roleLabel: "训练", ip: "192.0.2.11", ok: true, state: "operational", load1: 1, load5: 1, load15: 1, memAvailMib: 1000, memTotalMib: 2000, diskUsedPct: 20 }],
          },
        },
        "gpu-a100-02": {
          collectorHost: "gpu-a100-02",
          receivedAt: "2026-12-11T08:58:00Z",
          payload: {
            collectorHost: "gpu-a100-02",
            collectedAt: "2026-12-11T08:58:00Z",
            localNodes: [{ id: "host-gpu-a100-02", name: "GPU-02", category: "pve", ip: "192.0.2.12", ok: true, state: "operational", summary: "OK" }],
            sites: [],
            backups: [],
            pveHosts: [{ id: "host-gpu-a100-02", nodeId: "host-gpu-a100-02", hostName: "gpu-a100-02", displayName: "GPU-02", roleLabel: "训练", ip: "192.0.2.12", ok: true, state: "operational", load1: 1, load5: 1, load15: 1, memAvailMib: 1000, memTotalMib: 2000, diskUsedPct: 20 }],
          },
        },
      },
      15,
      nowMs,
    );
    expect(partialStale?.derivedState).toBe("degraded");
    expect(partialStale?.pveHosts?.find((h) => h.hostName === "gpu-4090-01")?.state).toBe("outage");
    expect(partialStale?.pveHosts?.find((h) => h.hostName === "gpu-a100-02")?.state).toBe("operational");

    const viewerDeleteDenied = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/collectors?host=gpu-4090-01`, {
        method: "DELETE",
        headers: { Origin: env.APP_ORIGIN, Cookie: viewerCookie },
      }),
      env,
    );
    expect(viewerDeleteDenied.status).toBe(403);

    const adminDeleteOk = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/collectors?host=gpu-4090-01`, {
        method: "DELETE",
        headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie },
      }),
      env,
    );
    expect(adminDeleteOk.status).toBe(200);
    const afterRemove = (await adminDeleteOk.json()) as { remainingCollectors: number; spaceView: HomeInfraView };
    expect(afterRemove.remainingCollectors).toBe(1);
    expect(afterRemove.spaceView.snapshot?.pveHosts?.map((h) => h.hostName)).toEqual(["gpu-a100-02"]);
  });

  it("seeds declarative presetSharedSpaces idempotently against real SQLite kv_cache schema without recreating deleted spaces", async () => {
    const db = createTestD1();
    await ensureSharedSpacesSchema(db);
    await seedPresetSharedSpaces(db, [
      {
        slug: "lab-compute",
        name: "课题组计算资源",
        description: "课题组 GPU / CPU 算力工作站实时负载",
        visibilityMode: "internal_members",
        viewerDomains: ["lab.example.org", "staff.example.org"],
        hideIpForViewers: false,
        ownerEmail: "pi@lab.example.org",
      },
    ]);
    const seeded = await getSharedSpaceRecord(db, "lab-compute");
    expect(seeded?.name).toBe("课题组计算资源");
    expect(seeded?.hideIpForViewers).toBe(false);

    // Deleting it and re-running seedPresetSharedSpaces respects the kv_cache marker
    await db.prepare("DELETE FROM shared_spaces WHERE slug = 'lab-compute'").run();
    await seedPresetSharedSpaces(db, [
      {
        slug: "lab-compute",
        name: "课题组计算资源",
      },
    ]);
    const afterDelete = await getSharedSpaceRecord(db, "lab-compute");
    expect(afterDelete).toBeNull();

    // Declarative retirement purges shared_spaces, members, tokens, vault entries, and tenant_spaces
    await seedPresetSharedSpaces(db, [
      {
        slug: "legacy-compute",
        name: "历史共享大屏",
        ownerEmail: "pi@lab.example.org",
      },
    ]);
    expect((await getSharedSpaceRecord(db, "legacy-compute"))?.name).toBe("历史共享大屏");
    await retireConfiguredSharedSpaces(db, ["legacy-compute"]);
    expect(await getSharedSpaceRecord(db, "legacy-compute")).toBeNull();
  });

  it("aggregates per-user CPU, AI VRAM, and storage across federated cluster nodes while deduplicating shared NFS volumes and excluding stale compute", async () => {
    const nowMs = Date.parse("2026-12-11T10:00:00Z");
    const merged = mergeCollectorSnapshots(
      {
        "gpu-01": {
          collectorHost: "gpu-01",
          receivedAt: "2026-12-11T09:58:00Z",
          payload: {
            collectorHost: "gpu-01",
            collectedAt: "2026-12-11T09:58:00Z",
            localNodes: [
              { id: "host-gpu-01", name: "GPU-01", category: "pve", ip: "192.0.2.11", ok: true, state: "operational", summary: "OK" },
            ],
            sites: [],
            backups: [],
            storageVolumes: [
              { id: "vol-nas", mount: "nfs://nas/datasets", label: "共享数据集 NAS", usedGib: 28000, totalGib: 40000, usedPct: 70, sharedKey: "nfs4:192.0.2.20:datasets" },
              { id: "vol-nvme", mount: "nvme0", label: "NVMe 暂存", usedGib: 1200, totalGib: 2000, usedPct: 60 },
            ],
            userResources: [
              {
                user: "chen_phd",
                cpuCoresUsed: 16.0,
                cpuPct: 1600,
                memUsedGib: 64.0,
                aiCardCount: 2,
                aiVramUsedGib: 42.5,
                storageUsedGib: 3440,
                storageBreakdown: [
                  { label: "共享数据集 NAS", usedGib: 3000, sharedKey: "nfs4:datasets:chen_phd" },
                  { label: "NVMe 暂存", usedGib: 440 },
                ],
                procCount: 4,
                activeHosts: ["gpu-01"],
                topCommand: "python3",
              },
              {
                user: "alumni_archive",
                cpuCoresUsed: 0,
                cpuPct: 0,
                memUsedGib: 0,
                aiCardCount: 0,
                aiVramUsedGib: 0,
                storageUsedGib: 5200,
                storageBreakdown: [
                  { label: "共享数据集 NAS", usedGib: 5200, sharedKey: "nfs4:datasets:alumni_archive" },
                ],
                procCount: 0,
                activeHosts: [],
              },
            ],
          },
        },
        "ppu-02": {
          collectorHost: "ppu-02",
          receivedAt: "2026-12-11T09:59:00Z",
          payload: {
            collectorHost: "ppu-02",
            collectedAt: "2026-12-11T09:59:00Z",
            localNodes: [
              { id: "host-ppu-02", name: "PPU-02", category: "pve", ip: "192.0.2.12", ok: true, state: "operational", summary: "OK" },
            ],
            sites: [],
            backups: [],
            storageVolumes: [
              // Same 40 TiB shared NFS volume mounted on node 2 -> must NOT double-count!
              { id: "vol-nas", mount: "nfs://nas/datasets", label: "共享数据集 NAS", usedGib: 28010, totalGib: 40000, usedPct: 70, sharedKey: "nfs4:192.0.2.20:datasets" },
              { id: "vol-nvme", mount: "nvme0", label: "NVMe 暂存", usedGib: 800, totalGib: 2000, usedPct: 40 },
            ],
            userResources: [
              {
                user: "chen_phd",
                cpuCoresUsed: 8.5,
                cpuPct: 850,
                memUsedGib: 48.0,
                aiCardCount: 1,
                aiVramUsedGib: 72.0,
                storageUsedGib: 3160,
                storageBreakdown: [
                  { label: "共享数据集 NAS", usedGib: 3000, sharedKey: "nfs4:datasets:chen_phd" },
                  { label: "NVMe 暂存", usedGib: 160 },
                ],
                procCount: 2,
                activeHosts: ["ppu-02"],
                topCommand: "vllm",
              },
            ],
          },
        },
        "stale-node-03": {
          collectorHost: "stale-node-03",
          receivedAt: "2026-12-11T08:00:00Z",
          payload: {
            collectorHost: "stale-node-03",
            collectedAt: "2026-12-11T08:00:00Z",
            localNodes: [
              { id: "host-stale-03", name: "Stale-03", category: "pve", ip: "192.0.2.13", ok: true, state: "operational", summary: "OK" },
            ],
            sites: [],
            backups: [],
            userResources: [
              {
                user: "chen_phd",
                cpuCoresUsed: 99.0,
                cpuPct: 9900,
                memUsedGib: 200.0,
                aiCardCount: 4,
                aiVramUsedGib: 96.0,
                storageUsedGib: null,
                procCount: 8,
                activeHosts: ["stale-node-03"],
              },
            ],
          },
        },
      },
      15,
      nowMs,
    );

    // 1 shared NFS volume + 2 distinct local NVMe volumes = 3 volumes (total 44,000 GiB, NOT 84,000 GiB)
    expect(merged?.storageVolumes?.length).toBe(3);
    const totalCapGib = (merged?.storageVolumes ?? []).reduce((s, v) => s + v.totalGib, 0);
    expect(totalCapGib).toBe(44000);

    // Per-user compute sums ONLY fresh nodes (gpu-01 + ppu-02), ignoring stale-node-03's 4 stale GPUs
    const chen = merged?.userResources?.find((u) => u.user === "chen_phd");
    expect(chen?.aiCardCount).toBe(3);
    expect(chen?.aiVramUsedGib).toBe(114.5);
    expect(chen?.cpuCoresUsed).toBe(24.5);
    expect(chen?.memUsedGib).toBe(112.0);
    expect(chen?.activeHosts).toEqual(["gpu-01", "ppu-02"]);
    expect(chen?.topCommand).toBe("vllm");
    // Shared NFS 3000 GiB counted ONCE + gpu-01 NVMe 440 GiB + ppu-02 NVMe 160 GiB = 3600 GiB
    expect(chen?.storageUsedGib).toBe(3600);

    // Idle-compute archival user retains storage attribution
    const alumni = merged?.userResources?.find((u) => u.user === "alumni_archive");
    expect(alumni?.aiCardCount).toBe(0);
    expect(alumni?.storageUsedGib).toBe(5200);
    expect(alumni?.activeHosts).toEqual([]);
  });

  it("serves static assets with strong ETag / 304 Not Modified and maintains read-through vault cache coherence on clear", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "perf-cache-vault-master-secret-32chars!!",
    });

    const firstJs = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/app.js`), env);
    expect(firstJs.status).toBe(200);
    const etag = firstJs.headers.get("ETag");
    expect(etag?.startsWith('"opl-')).toBe(true);

    const conditionalJs = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/app.js`, { headers: { "If-None-Match": etag! } }),
      env,
    );
    expect(conditionalJs.status).toBe(304);

    const adminCookie = await issueSignedSession(env, {
      sub: "99",
      email: "pi@lab.example.org",
      name: "Lab PI",
      role: "admin",
    });

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: adminCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ slug: "lab-compute", name: "课题组计算资源" }),
      }),
      env,
    );

    const demoLoad = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/demo-snapshot`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie },
      }),
      env,
    );
    expect(demoLoad.status).toBe(200);
    const loadedJson = (await demoLoad.json()) as { spaceView: HomeInfraView };
    expect(loadedJson.spaceView.snapshot?.userResources?.some((u) => u.user === "wang_ms")).toBe(true);
    expect(loadedJson.spaceView.snapshot?.pveHosts?.some((h) => h.nodeMode === "inference_service")).toBe(true);
    expect(loadedJson.spaceView.snapshot?.storageVolumes?.some((v) => v.poolRole === "ai_primary")).toBe(true);

    // Warm read hits read-through decrypted vault cache cleanly, and DELETE immediately invalidates it
    const warmRead = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute`, { headers: { Cookie: adminCookie } }),
      env,
    );
    expect(warmRead.status).toBe(200);

    const demoClear = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/demo-snapshot`, {
        method: "DELETE",
        headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie },
      }),
      env,
    );
    expect(demoClear.status).toBe(200);
    const clearedJson = (await demoClear.json()) as { spaceView: HomeInfraView };
    expect(clearedJson.spaceView.snapshot).toBeNull();
  });

  it("deduplicates HA VIP collector failovers (ctrl-node-01 -> ctrl-node-02 -> ctrl-node-ha) without duplicating the 4 control-plane service cards or cluster hosts", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "ha-failover-vault-master-secret-32chars!",
    });

    const adminCookie = await issueSignedSession(env, {
      sub: "108",
      email: "pi@lab.example.org",
      name: "Lab PI",
      role: "admin",
    });

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: adminCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ slug: "lab-compute", name: "课题组计算资源", hideIpForViewers: false }),
      }),
      env,
    );

    const { token } = (await (
      await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/tokens`, {
          method: "POST",
          headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ label: "ctrl-node-ha-collector" }),
        }),
        env,
      )
    ).json()) as { token: string };

    const buildClusterPayload = (collectorHost: string, collectedAt: string) => ({
      collectorHost,
      collectedAt,
      localNodes: [
        { id: "lab-core-gw", name: "课题组算力内网交换网关", category: "gateway" as const, ip: "192.0.2.1", ok: true, state: "operational" as const, summary: "25GbE" },
        { id: "svc-slurm-ha", name: "Slurm 统一调度与记账", category: "service" as const, ip: "192.0.2.86", ok: true, state: "operational" as const, summary: "空闲 960/960 核" },
        { id: "svc-freeipa-ha", name: "FreeIPA 统一身份双主 HA", category: "service" as const, ip: "192.0.2.82", ok: true, state: "operational" as const, summary: "双主容器在线" },
        { id: "svc-edge-hub", name: "边界出网代理与内网云台", category: "service" as const, ip: "192.0.2.29", ok: true, state: "operational" as const, summary: "代理在线" },
        { id: "svc-llm-api", name: "公共双模型推理 API", category: "service" as const, ip: "192.0.2.14", ok: true, state: "operational" as const, summary: "双模型就绪" },
        { id: "gpu-node-01", name: "gpu-node-01", category: "pve" as const, ip: "192.0.2.11", ok: true, state: "operational" as const, summary: "16xPPU" },
        { id: "gpu-node-02", name: "gpu-node-02", category: "pve" as const, ip: "192.0.2.12", ok: true, state: "operational" as const, summary: "8xA100" },
      ],
      sites: [
        {
          id: "primary-home",
          name: "课题组计算与存储集群",
          model: "14 台计算节点 · 12 个存储卷",
          connected: true,
          state: "operational" as const,
          deviceTotal: 7,
          deviceOnline: 7,
          coreDevices: [],
          devices: [],
        },
      ],
      backups: [],
      pveHosts: [
        { id: "gpu-node-01", nodeId: "gpu-node-01", hostName: "gpu-node-01", displayName: "gpu-node-01", roleLabel: "大模型训练核心", ip: "192.0.2.11", ok: true, state: "operational" as const, load1: 2, load5: 2, load15: 2, memAvailMib: 500000, memTotalMib: 1000000, diskUsedPct: 20 },
        { id: "gpu-node-02", nodeId: "gpu-node-02", hostName: "gpu-node-02", displayName: "gpu-node-02", roleLabel: "AI 训练与微调", ip: "192.0.2.12", ok: true, state: "operational" as const, load1: 4, load5: 4, load15: 4, memAvailMib: 400000, memTotalMib: 1000000, diskUsedPct: 35 },
      ],
    });

    // 1. Direct mergeCollectorSnapshots test against pre-existing vault map containing stale ctrl-node-01 + fresh ctrl-node-02
    const nowMs = Date.parse("2026-12-13T08:00:00Z");
    const legacyMerged = mergeCollectorSnapshots(
      {
        "ctrl-node-01": {
          collectorHost: "ctrl-node-01",
          receivedAt: "2026-12-13T02:00:00Z", // 360m stale
          payload: buildClusterPayload("ctrl-node-01", "2026-12-13T02:00:00Z"),
        },
        "ctrl-node-02": {
          collectorHost: "ctrl-node-02",
          receivedAt: "2026-12-13T07:59:00Z", // 1m fresh
          payload: buildClusterPayload("ctrl-node-02", "2026-12-13T07:59:00Z"),
        },
      },
      15,
      nowMs,
    );
    const svcCards = (legacyMerged?.localNodes ?? []).filter((n) => n.category === "service");
    expect(svcCards.map((c) => `${c.id}:${c.state}`)).toEqual([
      "svc-slurm-ha:operational",
      "svc-freeipa-ha:operational",
      "svc-edge-hub:operational",
      "svc-llm-api:operational",
    ]);
    expect(legacyMerged?.pveHosts?.map((h) => `${h.id}:${h.state}`)).toEqual([
      "gpu-node-01:operational",
      "gpu-node-02:operational",
    ]);
    expect(legacyMerged?.derivedState).toBe("operational");

    // 2. End-to-end ingest test: ctrl-node-01 pushes -> VIP fails over / upgrades to ctrl-node-ha
    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(buildClusterPayload("ctrl-node-01", "2026-12-13T07:50:00Z")),
      }),
      env,
    );
    const failoverResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(buildClusterPayload("ctrl-node-ha", "2026-12-13T08:00:00Z")),
      }),
      env,
    );
    const failoverJson = (await failoverResp.json()) as { collectorCount: number; collectorHost: string };
    expect(failoverJson.collectorCount).toBe(1);
    expect(failoverJson.collectorHost).toBe("ctrl-node-ha");
  });

  it("isolates cloud-target probes from federated LAN collectors (preventing (+1) cascade forking and deadman masking) and marks stale gateway/custom nodes offline uniformly", async () => {
    const { vi } = await import("vitest");
    const { evaluateHomeInfraDeadman, persistTenantHomeInfraSnapshot } = await import("../src/routes/home-infra.ts");
    const { runCloudTargetsProbeForSpace } = await import("../src/routes/tenant-cloud-targets.ts");
    const { getTenantVaultEntry } = await import("../src/tenant/vault.ts");

    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "cloud-lan-isolation-vault-secret-32chars!",
    });

    const adminCookie = await issueSignedSession(env, {
      sub: "201",
      email: "pi@lab.example.org",
      name: "Lab PI",
      role: "admin",
    });

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/spaces`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "lab-compute", name: "课题组计算资源", hideIpForViewers: false }),
      }),
      env,
    );

    const t0 = Date.parse("2026-12-13T07:00:00Z");
    const space = {
      tenantSub: "space:lab-compute",
      tenantEmail: "pi@lab.example.org",
      displayName: "课题组计算资源",
      staleThresholdMinutes: 15,
      autocastStaleMinutes: 20,
      alertsEnabled: false,
      createdAt: "2026-12-13T07:00:00Z",
      updatedAt: "2026-12-13T07:00:00Z",
    };

    // Seed 2 federated LAN collectors (merged collectorHost = "gpu-02 (+1)")
    for (const [host, ip] of [
      ["gpu-01", "192.0.2.11"],
      ["gpu-02", "192.0.2.12"],
    ] as const) {
      await persistTenantHomeInfraSnapshot(
        env,
        { tenantSub: space.tenantSub, tenantEmail: space.tenantEmail, space },
        {
          collectorHost: host,
          collectedAt: new Date(t0).toISOString(),
          localNodes: [
            { id: "lan-gateway", name: "内网网关", category: "gateway", ip: "192.0.2.1", ok: true, state: "operational", summary: "GW OK" },
            { id: "custom-dns", name: "内网 DNS", category: "router", ip: "192.0.2.53", ok: true, state: "operational", summary: "DNS OK" },
            { id: host, name: host, category: "pve", ip, ok: true, state: "operational", summary: "GPU OK" },
          ],
          sites: [],
          backups: [],
          pveHosts: [{ id: host, nodeId: host, hostName: host, displayName: host, roleLabel: "GPU", ip, ok: true, state: "operational", load1: 1, load5: 1, load15: 1, memAvailMib: 1000, memTotalMib: 2000, diskUsedPct: 20 }],
        },
        t0,
        { skipAlertDispatch: true },
      );
    }

    vi.stubGlobal("fetch", async () => new Response("OK", { status: 200 }));
    try {
      // Configure a public cloud target and run 3 consecutive 5-minute cloud probe ticks (t+5m, t+10m, t+20m)
      const putTargets = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/cloud-targets`, {
          method: "PUT",
          headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            siteName: "课题组公网入口",
            targets: [{ name: "课题组文档站", url: "https://docs.example.org/health", category: "service" }],
          }),
        }),
        env,
      );
      expect(putTargets.status).toBe(200);

      const cfg = {
        siteName: "课题组公网入口",
        targets: [{ name: "课题组文档站", url: "https://docs.example.org/health", category: "service" as const }],
        updatedAt: new Date(t0).toISOString(),
      };
      await runCloudTargetsProbeForSpace(env, space, cfg, t0 + 5 * 60_000);
      await runCloudTargetsProbeForSpace(env, space, cfg, t0 + 10 * 60_000);
      await runCloudTargetsProbeForSpace(env, space, cfg, t0 + 20 * 60_000);

      // 1. home_infra:collectors must contain ONLY ["gpu-01", "gpu-02"] — ZERO "gpu-02 (+1)" or "opl-cloud-probe" pollution!
      const rawCollectors = await getTenantVaultEntry<Record<string, { receivedAt: string }>>(
        env,
        "space:lab-compute",
        "home_infra:collectors",
        new Date(t0 + 20 * 60_000).toISOString(),
      );
      expect(Object.keys(rawCollectors ?? {}).sort()).toEqual(["gpu-01", "gpu-02"]);
      expect(rawCollectors?.["gpu-01"]?.receivedAt).toBe("2026-12-13T07:00:00.000Z");

      // 2. Because LAN collectors have not pushed for 20m (>= 15m threshold), deadman MUST detect staleness despite active cloud probes!
      await evaluateHomeInfraDeadman(env, new Date(t0 + 20 * 60_000).toISOString());
      const dm = await getTenantVaultEntry<{ status: string }>(
        env,
        "space:lab-compute",
        "home_infra:deadman",
        new Date(t0 + 20 * 60_000).toISOString(),
      );
      expect(dm?.status).toBe("stale");

      // 3. Clearing cloud targets removes cloud-* nodes cleanly
      const clearTargets = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/spaces/lab-compute/cloud-targets`, {
          method: "PUT",
          headers: { Origin: env.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ siteName: "课题组公网入口", targets: [] }),
        }),
        env,
      );
      const clearedBody = (await clearTargets.json()) as { spaceView: HomeInfraView };
      expect(clearedBody.spaceView.snapshot?.localNodes.some((n) => n.id.startsWith("cloud-"))).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }

    // 4. All-stale multi-collector merge marks gateway AND custom-* nodes as outage (no half-green/half-red cards)
    // and deduplicates identical (hostName, mount) local scratch volumes across collectors
    const allStaleMerged = mergeCollectorSnapshots(
      {
        "ha-a": {
          collectorHost: "ha-a",
          receivedAt: "2026-12-13T06:00:00Z",
          payload: {
            collectorHost: "ha-a",
            collectedAt: "2026-12-13T06:00:00Z",
            localNodes: [
              { id: "lan-gateway", name: "内网网关", category: "gateway", ip: "192.0.2.1", ok: true, state: "operational", summary: "GW" },
              { id: "custom-nas", name: "自定义存储", category: "nas", ip: "192.0.2.20", ok: true, state: "operational", summary: "NAS" },
            ],
            sites: [],
            backups: [{ name: "每日归档", ok: true, ageHours: 2, sizeBytes: 1024, latestFile: "a.tar.zst", detail: "正常" }],
            storageVolumes: [{ id: "vol-cache", mount: "/cache", label: "高速缓存", hostName: "gpu-01", usedGib: 100, totalGib: 500, usedPct: 20 }],
          },
        },
        "ha-b": {
          collectorHost: "ha-b",
          receivedAt: "2026-12-13T06:10:00Z",
          payload: {
            collectorHost: "ha-b",
            collectedAt: "2026-12-13T06:10:00Z",
            localNodes: [
              { id: "lan-gateway", name: "内网网关", category: "gateway", ip: "192.0.2.1", ok: true, state: "operational", summary: "GW" },
              { id: "custom-nas", name: "自定义存储", category: "nas", ip: "192.0.2.20", ok: true, state: "operational", summary: "NAS" },
            ],
            sites: [],
            backups: [],
            storageVolumes: [{ id: "vol-cache", mount: "/cache", label: "高速缓存", hostName: "gpu-01", usedGib: 120, totalGib: 500, usedPct: 24 }],
          },
        },
      },
      15,
      Date.parse("2026-12-13T07:00:00Z"),
    );
    expect(allStaleMerged?.localNodes.every((n) => n.ok === false && n.state === "outage")).toBe(true);
    expect(allStaleMerged?.backups[0]?.ok).toBe(false);
    expect(allStaleMerged?.storageVolumes?.length).toBe(1);
    expect(allStaleMerged?.storageVolumes?.[0]?.usedGib).toBe(120);
  });
});
