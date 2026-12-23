import { describe, expect, it } from "vitest";
import {
  evaluateDlPrewarmAlertTransition,
  probeSingleHttpService,
} from "../src/collectors/http-probes.ts";
import type { DlPrewarmStats, ServiceDefinition } from "../src/types.ts";

const SAMPLE_SERVICE: ServiceDefinition = {
  id: "api-example",
  name: "Example API",
  region: "us-west",
  tier: "p0",
  group: "core-sv",
  visibility: "public",
  kind: "http",
  endpoint: "api.example.test",
  url: "https://api.example.test/health",
  expectedStatuses: [200],
  expectedIps: ["198.51.100.10"],
  degradedLatencyMs: 2500,
  description: "Example service for probe timing tests",
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("probeSingleHttpService timing isolation from DoH checks", () => {
  it("measures only HTTP probe latency when concurrent DoH resolution is slower", async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        await delay(350);
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, data: "198.51.100.10" }],
          }),
          { status: 200, headers: { "Content-Type": "application/dns-json" } },
        );
      }
      await delay(10);
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const wallStart = Date.now();
    const rec = await probeSingleHttpService(SAMPLE_SERVICE, "2026-12-16T00:00:00.000Z", { fetchImpl });
    const wallElapsed = Date.now() - wallStart;

    expect(wallElapsed).toBeGreaterThanOrEqual(300);
    expect(rec.ok).toBe(true);
    expect(rec.state).toBe("operational");
    expect(rec.statusCode).toBe(200);
    expect(rec.latencyMs).toBeGreaterThanOrEqual(1);
    expect(rec.latencyMs).toBeLessThan(wallElapsed - 150);
    expect(rec.detail.dnsDrift).toBe(false);
    expect(rec.detail.dnsResolvedIps).toEqual(["198.51.100.10"]);
  });

  it("still marks service as degraded when DoH detects unexpected IP drift", async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, data: "203.0.113.99" }],
          }),
          { status: 200, headers: { "Content-Type": "application/dns-json" } },
        );
      }
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    };

    const rec = await probeSingleHttpService(SAMPLE_SERVICE, "2026-12-16T00:00:00.000Z", { fetchImpl });
    expect(rec.ok).toBe(true);
    expect(rec.state).toBe("degraded");
    expect(rec.detail.dnsDrift).toBe(true);
    expect(rec.detail.dnsResolvedIps).toEqual(["203.0.113.99"]);
  });

  it("preserves isolated HTTP failure latency even when concurrent DoH completes later", async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        await delay(350);
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, data: "198.51.100.10" }],
          }),
          { status: 200, headers: { "Content-Type": "application/dns-json" } },
        );
      }
      await delay(10);
      throw new Error("connection refused");
    };

    const wallStart = Date.now();
    const rec = await probeSingleHttpService(SAMPLE_SERVICE, "2026-12-16T00:00:00.000Z", { fetchImpl });
    const wallElapsed = Date.now() - wallStart;
    expect(wallElapsed).toBeGreaterThanOrEqual(300);
    expect(rec.ok).toBe(false);
    expect(rec.state).toBe("outage");
    expect(rec.statusCode).toBe(0);
    expect(rec.latencyMs).toBeLessThan(wallElapsed - 150);
    expect(rec.detail.dnsDrift).toBe(false);
    expect(rec.detail.dnsResolvedIps).toEqual(["198.51.100.10"]);
  });
});

function makePrewarmStats(overrides: Partial<DlPrewarmStats> = {}): DlPrewarmStats {
  return {
    enabled: true,
    runsTotal: 10,
    lastRunAt: "2026-12-23T04:00:00Z",
    lastDurationMs: 3200,
    lastTriggerSource: "periodic",
    checkedTargets: 147,
    warmedFiles: 1,
    renewedFiles: 10,
    freshFiles: 120,
    skippedFiles: 16,
    failedTargets: 0,
    bytesFetched: 4096,
    lastError: "",
    ...overrides,
  };
}

describe("evaluateDlPrewarmAlertTransition", () => {
  it("suppresses a single partial failure cycle and records streak=1", () => {
    const d1 = evaluateDlPrewarmAlertTransition(
      null,
      makePrewarmStats({ failedTargets: 1, lastError: "/archive/example.tar.gz returned HTTP 502" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(d1.transition).toBeUndefined();
    expect(d1.stateChanged).toBe(true);
    expect(d1.nextState.active).toBe(false);
    expect(d1.nextState.consecutiveFailedCycles).toBe(1);
    expect(d1.nextState.lastFailedCycleKey).toBe("run:2026-12-23T04:00:00Z");
  });

  it("deduplicates repeated probes and cross-collector calls for the same prewarm cycle", () => {
    const failed = makePrewarmStats({
      runsTotal: 11,
      lastRunAt: "2026-12-23T04:10:00Z",
      failedTargets: 1,
      lastError: "/archive/a.tar.gz returned HTTP 502",
    });
    const d1 = evaluateDlPrewarmAlertTransition(null, failed, { endpointLabel: "mirror.example.test" });
    const d2 = evaluateDlPrewarmAlertTransition(d1.nextState, failed, {
      endpointLabel: "node-example",
      extraAlerts: { "dl:prewarm_failed": "download cache prewarm failed_targets=1" },
    });
    expect(d2.transition).toBeUndefined();
    expect(d2.stateChanged).toBe(false);
    expect(d2.nextState.consecutiveFailedCycles).toBe(1);
  });

  it("opens minor degraded incident on 2nd consecutive failed cycle and resolves with openedSeverity=minor", () => {
    const d1 = evaluateDlPrewarmAlertTransition(
      null,
      makePrewarmStats({
        runsTotal: 11,
        lastRunAt: "2026-12-23T04:10:00Z",
        failedTargets: 1,
        lastError: "HTTP 502",
      }),
      { endpointLabel: "mirror.example.test" },
    );
    const d2 = evaluateDlPrewarmAlertTransition(
      d1.nextState,
      makePrewarmStats({
        runsTotal: 12,
        lastRunAt: "2026-12-23T04:40:00Z",
        failedTargets: 2,
        lastError: "HTTP 502",
      }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(d2.stateChanged).toBe(true);
    expect(d2.nextState.active).toBe(true);
    expect(d2.nextState.severity).toBe("minor");
    expect(d2.transition?.eventType).toBe("incident_open");
    expect(d2.transition?.severity).toBe("minor");
    expect(d2.transition?.summary).toContain("连续 2 轮预热部分异常");

    const d3 = evaluateDlPrewarmAlertTransition(
      d2.nextState,
      makePrewarmStats({ runsTotal: 13, lastRunAt: "2026-12-23T05:10:00Z", failedTargets: 0, lastError: "" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(d3.stateChanged).toBe(true);
    expect(d3.nextState.active).toBe(false);
    expect(d3.nextState.consecutiveFailedCycles).toBe(0);
    expect(d3.transition?.eventType).toBe("incident_resolved");
    expect(d3.transition?.severity).toBe("minor");
    expect(d3.transition?.openedSeverity).toBe("minor");
  });

  it("resets streak silently when a single partial failure recovers before the next failure", () => {
    const d1 = evaluateDlPrewarmAlertTransition(
      null,
      makePrewarmStats({ runsTotal: 20, lastRunAt: "2026-12-23T06:00:00Z", failedTargets: 1, lastError: "HTTP 502" }),
      { endpointLabel: "mirror.example.test" },
    );
    const dOk = evaluateDlPrewarmAlertTransition(
      d1.nextState,
      makePrewarmStats({ runsTotal: 21, lastRunAt: "2026-12-23T06:30:00Z", failedTargets: 0, lastError: "" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(dOk.transition).toBeUndefined();
    expect(dOk.stateChanged).toBe(true);
    expect(dOk.nextState.consecutiveFailedCycles).toBe(0);

    const dNextFail = evaluateDlPrewarmAlertTransition(
      dOk.nextState,
      makePrewarmStats({ runsTotal: 22, lastRunAt: "2026-12-23T07:00:00Z", failedTargets: 1, lastError: "HTTP 503" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(dNextFail.transition).toBeUndefined();
    expect(dNextFail.nextState.consecutiveFailedCycles).toBe(1);
  });

  it("opens major incident immediately for disabled, stale, or total failure", () => {
    const disabled = evaluateDlPrewarmAlertTransition(null, makePrewarmStats({ enabled: false }), {
      endpointLabel: "mirror.example.test",
    });
    expect(disabled.transition?.eventType).toBe("incident_open");
    expect(disabled.transition?.severity).toBe("major");

    const stale = evaluateDlPrewarmAlertTransition(null, makePrewarmStats(), {
      endpointLabel: "mirror.example.test",
      extraAlerts: { "dl:prewarm_stale": "prewarm stale (> 4200s)" },
    });
    expect(stale.transition?.eventType).toBe("incident_open");
    expect(stale.transition?.severity).toBe("major");

    const totalFail = evaluateDlPrewarmAlertTransition(
      null,
      makePrewarmStats({ checkedTargets: 147, failedTargets: 147, lastError: "network down" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(totalFail.transition?.eventType).toBe("incident_open");
    expect(totalFail.transition?.severity).toBe("major");
  });

  it("preserves legacy KV compatibility by defaulting openedSeverity to major on resolve", () => {
    const resolved = evaluateDlPrewarmAlertTransition(
      { active: true, summary: "legacy prewarm alert" },
      makePrewarmStats({ failedTargets: 0, lastError: "" }),
      { endpointLabel: "mirror.example.test" },
    );
    expect(resolved.transition?.eventType).toBe("incident_resolved");
    expect(resolved.transition?.openedSeverity).toBe("major");
    expect(resolved.nextState.active).toBe(false);
  });
});
