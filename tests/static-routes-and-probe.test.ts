import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSpaHtmlPath } from "../src/api.ts";
import { tryServeFactory3dNodeAsset } from "../src/node/server.ts";
import { FACTORY_3D_CSP } from "../src/routes/http.ts";
import { handleWorkerFetch } from "../src/worker.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

function createMockAssetsFetcher() {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
      if (
        u.pathname === "/autocast/3d" ||
        u.pathname === "/autocast/pixel" ||
        u.pathname === "/autocast/3d/index.html" ||
        u.pathname === "/autocast/pixel/index.html" ||
        u.pathname === "/autocast/views/custom/index.html"
      ) {
        const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
        // Simulate raw Cloudflare ASSETS returning duplicate /* + /autocast/* headers to prove Worker normalization.
        headers.append(
          "Content-Security-Policy",
          "default-src 'self'; frame-ancestors 'none'; base-uri 'self'",
        );
        headers.append("Content-Security-Policy", FACTORY_3D_CSP);
        headers.append("X-Frame-Options", "DENY");
        headers.append("X-Frame-Options", "SAMEORIGIN");
        return new Response("<!doctype html><title>Static View</title>", {
          status: 200,
          headers,
        });
      }
      if (u.pathname === "/autocast/3d/assets/app.js" || u.pathname === "/autocast/pixel/assets/app.js") {
        return new Response("console.log('ok');", {
          status: 200,
          headers: { "Content-Type": "application/javascript; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as Fetcher;
}

describe("Static view routes, trailing-slash SPA routes, wrangler config & private-probe sysctl -i", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const mode of [
    { label: "with PRIMARY_ORIGIN", primaryOrigin: "https://primary.example.test" },
    { label: "without PRIMARY_ORIGIN (standalone)", primaryOrigin: "" },
  ]) {
    it(`redirects /autocast/3d and /autocast/pixel to trailing slash and serves static view assets with factory3dSecurityHeaders (${mode.label})`, async () => {
      const db = createTestD1();
      const env = makeEnv(db, {
        PRIMARY_ORIGIN: mode.primaryOrigin,
        ASSETS: createMockAssetsFetcher(),
      });
      const upstreamFetch = vi.fn(async () => new Response("unexpected primary hit", { status: 500 }));
      vi.stubGlobal("fetch", upstreamFetch);

      for (const rootPath of ["/autocast/3d", "/autocast/pixel"]) {
        const redirectResp = await handleWorkerFetch(new Request(`${env.APP_ORIGIN}${rootPath}?demo=1`), env);
        expect(redirectResp.status).toBe(302);
        expect(redirectResp.headers.get("Location")).toBe(`${rootPath}/?demo=1`);
      }

      for (const viewPath of ["/autocast/3d/", "/autocast/pixel/", "/autocast/views/custom/"]) {
        const htmlResp = await handleWorkerFetch(new Request(`${env.APP_ORIGIN}${viewPath}`), env);
        expect(htmlResp.status).toBe(200);
        expect(htmlResp.headers.get("Content-Type")).toContain("text/html");
        const csp = htmlResp.headers.get("Content-Security-Policy") ?? "";
        expect(csp).toBe(FACTORY_3D_CSP);
        expect(csp).toContain("'wasm-unsafe-eval'");
        expect(csp).toContain("frame-ancestors 'self'");
        expect(csp).not.toContain("frame-ancestors 'none'");
        expect(htmlResp.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
        expect(htmlResp.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
        expect(htmlResp.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(htmlResp.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");
      }

      const assetResp = await handleWorkerFetch(new Request(`${env.APP_ORIGIN}/autocast/3d/assets/app.js`), env);
      expect(assetResp.status).toBe(200);
      expect(assetResp.headers.get("Content-Security-Policy")).toBe(FACTORY_3D_CSP);
      expect(assetResp.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
      expect(assetResp.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(assetResp.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

      expect(upstreamFetch).not.toHaveBeenCalled();
    });

    it(`serves trailing-slash SPA routes directly without 404 or upstream proxy (${mode.label})`, async () => {
      const db = createTestD1();
      const env = makeEnv(db, {
        PRIMARY_ORIGIN: mode.primaryOrigin,
        ASSETS: createMockAssetsFetcher(),
      });
      const upstreamFetch = vi.fn(async () => new Response("unexpected primary hit", { status: 500 }));
      vi.stubGlobal("fetch", upstreamFetch);

      for (const route of [
        "/fleet",
        "/fleet/",
        "/home-infra",
        "/home-infra/",
        "/autocast",
        "/autocast/",
        "/alerts",
        "/alerts/",
        "/spaces/new",
        "/spaces/new/",
        "/spaces/demo-team",
        "/spaces/demo-team/",
      ]) {
        expect(isSpaHtmlPath(route)).toBe(true);
        const resp = await handleWorkerFetch(new Request(`${env.APP_ORIGIN}${route}`), env);
        expect(resp.status).toBe(200);
        expect(resp.headers.get("Content-Type")).toContain("text/html");
      }

      expect(upstreamFetch).not.toHaveBeenCalled();
    });
  }

  it("serves trailing-slash SPA routes in Node static handler via isSpaHtmlPath", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opl-spa-node-"));
    tempDirs.push(tmp);
    fs.writeFileSync(path.join(tmp, "index.html"), "<!doctype html><title>SPA</title>");

    for (const route of ["/fleet/", "/home-infra/", "/autocast/", "/alerts/", "/spaces/new/", "/spaces/team-1/"]) {
      const resp = tryServeFactory3dNodeAsset(new URL(`https://status.example.com${route}`), "GET", tmp);
      expect(resp?.status).toBe(200);
      expect(resp?.headers.get("Content-Type")).toContain("text/html");
      expect(resp?.headers.get("X-Frame-Options")).toBe("DENY");
    }
  });

  it("declares trailing-slash SPA and static view paths in wrangler.jsonc assets.run_worker_first and unsets conflicting _headers", () => {
    const raw = fs.readFileSync(path.resolve(process.cwd(), "wrangler.jsonc"), "utf8");
    const cfg = JSON.parse(raw) as { assets?: { run_worker_first?: string[] } };
    const runFirst = cfg.assets?.run_worker_first ?? [];
    for (const route of [
      "/fleet",
      "/fleet/",
      "/home-infra",
      "/home-infra/",
      "/autocast",
      "/autocast/",
      "/alerts",
      "/alerts/",
      "/autocast/3d",
      "/autocast/3d/*",
      "/autocast/pixel",
      "/autocast/pixel/*",
      "/autocast/views/*",
    ]) {
      expect(runFirst).toContain(route);
    }

    const headersFile = fs.readFileSync(path.resolve(process.cwd(), "dist", "public-assets", "_headers"), "utf8");
    for (const prefix of ["/autocast/3d/*", "/autocast/pixel/*", "/autocast/views/*"]) {
      const idx = headersFile.indexOf(`${prefix}\n`);
      expect(idx).toBeGreaterThan(-1);
      const section = headersFile.slice(idx, idx + 220);
      expect(section).toContain("! Content-Security-Policy");
      expect(section).toContain("! X-Frame-Options");
      expect(section).toContain("X-Frame-Options: SAMEORIGIN");
    }
  });

  it("passes sysctl -i in agents/private-probe.py _read_darwin_sysctl_batch so missing OIDs do not drop the batch", () => {
    const pyScript = `
import importlib.util, json, pathlib
from unittest import mock

probe_path = pathlib.Path("agents/private-probe.py").resolve()
spec = importlib.util.spec_from_file_location("private_probe", probe_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

seen = []
def fake_check_output(cmd, timeout=2.0):
    seen.append(list(cmd))
    return "hw.memsize: 68719476736\\nkern.boottime: { sec = 1798246686, usec = 0 }\\n"

with mock.patch.object(mod, "check_output_text", side_effect=fake_check_output):
    res = mod._read_darwin_sysctl_batch(["hw.memsize", "machdep.cpu.brand_string", "kern.boottime"])

print(json.dumps({"seen": seen, "res": res}))
`;
    const out = execFileSync("python3", ["-c", pyScript], { cwd: process.cwd(), encoding: "utf8" });
    const parsed = JSON.parse(out.trim()) as { seen: string[][]; res: Record<string, string> };
    expect(parsed.seen).toEqual([
      ["sysctl", "-i", "hw.memsize", "machdep.cpu.brand_string", "kern.boottime"],
    ]);
    expect(parsed.res["hw.memsize"]).toBe("68719476736");
    expect(parsed.res["kern.boottime"]).toContain("1798246686");
    expect(parsed.res["machdep.cpu.brand_string"]).toBeUndefined();
  });
});
