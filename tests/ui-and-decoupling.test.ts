import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { INSTANCE_CONFIG } from "../config/instance.config.ts";
import { fmtRelativeSync, stateLabel } from "../web/shared/format.ts";
import { setUiLocale, toggleUiLocale, tr } from "../web/shared/i18n.ts";
import type { StatusResponse } from "../web/shared/types.ts";
import { buildCloudTopologyGraph } from "../web/views/cloud-topology.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("3-Axis Decoupling, Bilingual UI Localization, CLI Init & Zero-Disclosure Scanner", () => {
  it("loads starter services from declarative config/endpoints.json and toggles zh-CN / en UI locale", () => {
    expect(INSTANCE_CONFIG.services.length).toBeGreaterThanOrEqual(1);
    expect(CAPABILITIES_CONFIG.auth.allowTokenLogin).toBe(true);

    setUiLocale("zh-CN");
    expect(tr("全部正常", "All Systems Operational")).toBe("全部正常");
    expect(stateLabel("operational")).toBe("运行正常");
    expect(fmtRelativeSync("2026-12-09T00:00:00Z", Date.parse("2026-12-09T00:05:00Z")).relative).toBe(
      "5 分钟前同步",
    );

    const next = toggleUiLocale();
    expect(next).toBe("en");
    expect(tr("全部正常", "All Systems Operational")).toBe("All Systems Operational");
    expect(stateLabel("operational")).toBe("Operational");
    expect(fmtRelativeSync("2026-12-09T00:00:00Z", Date.parse("2026-12-09T00:05:00Z")).relative).toBe(
      "Synced 5m ago",
    );

    const sampleStatus: StatusResponse = {
      generatedAt: "2026-12-09T00:05:00Z",
      windowDays: 90,
      authenticated: false,
      overallState: "operational",
      auth: { providerName: "OIDC SSO", loginUrl: "/auth/login" },
      regions: INSTANCE_CONFIG.regions.map((r) => ({
        id: r.id,
        priority: r.priority,
        name: r.publicName ?? r.name,
        tierLabel: r.publicTierLabel ?? r.tierLabel,
        subtitle: r.publicSubtitle ?? r.subtitle,
      })),
      services: INSTANCE_CONFIG.services.map((s) => ({
        id: s.id,
        name: s.publicName ?? s.name,
        region: s.region,
        tier: s.tier,
        group: s.group,
        visibility: s.visibility,
        kind: s.kind,
        endpoint: s.endpoint,
        description: s.publicDescription ?? s.description,
        state: "operational",
        ok: true,
        statusCode: 200,
        latencyMs: 38,
        checkedAt: "2026-12-09T00:05:00Z",
        uptimePct: 100,
        detail: {},
        bars: [],
      })),
      incidents: [],
    };
    const graph = buildCloudTopologyGraph(sampleStatus);
    expect(graph.nodes.some((n) => n.id === "topo-root")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "topo-reg-core")).toBe(true);
    expect(graph.edges.length).toBeGreaterThanOrEqual(1);
    setUiLocale("zh-CN");
  });

  it("supports npm run init -- --dry-run and passes public-release-check with 0 violations", () => {
    const initOut = execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "init.mjs"),
        "--name",
        "Demo Studio",
        "--origin",
        "https://status.demo.example",
        "--endpoints",
        "API=https://api.demo.example/healthz,Portal=https://demo.example/",
        "--dry-run",
      ],
      { encoding: "utf8" },
    );
    const parsedInit = JSON.parse(initOut) as {
      ok: boolean;
      dryRun: boolean;
      brand: string;
      servicesConfigured: Array<{ id: string }>;
    };
    expect(parsedInit.ok).toBe(true);
    expect(parsedInit.dryRun).toBe(true);
    expect(parsedInit.brand).toBe("Demo Studio");
    expect(parsedInit.servicesConfigured.length).toBe(2);

    const checkOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "public-release-check.mjs")],
      { encoding: "utf8" },
    );
    const parsedCheck = JSON.parse(checkOut) as { ok: boolean; violations: number };
    expect(parsedCheck.ok).toBe(true);
    expect(parsedCheck.violations).toBe(0);
  });
});
