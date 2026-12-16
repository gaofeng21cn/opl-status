import { describe, expect, it } from "vitest";
import { probeSingleHttpService } from "../src/collectors/http-probes.ts";
import type { ServiceDefinition } from "../src/types.ts";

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
        await delay(220);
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

    expect(wallElapsed).toBeGreaterThanOrEqual(180);
    expect(rec.ok).toBe(true);
    expect(rec.state).toBe("operational");
    expect(rec.statusCode).toBe(200);
    expect(rec.latencyMs).toBeGreaterThanOrEqual(1);
    expect(rec.latencyMs).toBeLessThan(140);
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
        await delay(220);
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

    const rec = await probeSingleHttpService(SAMPLE_SERVICE, "2026-12-16T00:00:00.000Z", { fetchImpl });
    expect(rec.ok).toBe(false);
    expect(rec.state).toBe("outage");
    expect(rec.statusCode).toBe(0);
    expect(rec.latencyMs).toBeLessThan(140);
    expect(rec.detail.dnsDrift).toBe(false);
    expect(rec.detail.dnsResolvedIps).toEqual(["198.51.100.10"]);
  });
});
