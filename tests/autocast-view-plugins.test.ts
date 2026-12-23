import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tryServeFactory3dNodeAsset } from "../src/node/server.ts";
import {
  listAutoCastViewPlugins,
  resolveAutoCastViewPlugin,
} from "../web/views/autocast-view-registry.ts";

describe("AutoCast pluggable view registry & pixel bundle", () => {
  it("resolves built-in view modes and aliases cleanly", () => {
    const ids = listAutoCastViewPlugins().map((p) => p.id);
    expect(ids).toContain("overview");
    expect(ids).toContain("factory");
    expect(ids).toContain("pixel");
    expect(ids).toContain("workshop3d");

    expect(resolveAutoCastViewPlugin("2.5d").id).toBe("pixel");
    expect(resolveAutoCastViewPlugin("pixel").entry).toBe("/autocast/pixel/");
    expect(resolveAutoCastViewPlugin("3d").id).toBe("workshop3d");
    expect(resolveAutoCastViewPlugin("unknown").id).toBe("overview");
  });

  it("serves built /autocast/pixel/ bundle with strict CSP and redirects missing slash", () => {
    const pixelIndex = path.resolve(process.cwd(), "dist/public-assets/autocast/pixel/index.html");
    expect(fs.existsSync(pixelIndex)).toBe(true);

    const redir = tryServeFactory3dNodeAsset(new URL("http://localhost/autocast/pixel?demo=1"), "GET");
    expect(redir?.status).toBe(302);
    expect(redir?.headers.get("Location")).toBe("/autocast/pixel/?demo=1");

    const htmlResp = tryServeFactory3dNodeAsset(new URL("http://localhost/autocast/pixel/"), "GET");
    expect(htmlResp?.status).toBe(200);
    expect(htmlResp?.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
  });
});
