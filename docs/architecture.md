# Architecture Blueprint

`opl-status` separates **what you monitor**, **where it runs**, and **which cloud capabilities are active** along three orthogonal axes so the same codebase scales cleanly from a zero-cost single Cloudflare Worker to a Dual-Cloud active-passive operations platform.

## 1. Three-Axis Decoupling

| Axis | Files | Responsibility |
| --- | --- | --- |
| **Configuration** | `config/endpoints.json`, `config/instance.config.ts`, `config/deploy.config.json`, `config/home-topology.config.ts` | Brand metadata, public/private HTTP endpoints, region layout, optional host thresholds, billing baseline, and single-runtime vs. dual-cloud topology. |
| **Contracts** | `src/contracts/providers.ts`, `src/contracts/registry.ts` | Runtime-neutral TypeScript interfaces (`ProbeCollectorProvider`, `BillingCollectorProvider`, `CapabilitiesConfig`) decoupling the core status state machine from specific cloud APIs. |
| **Capabilities & Environment** | `config/capabilities.config.ts`, `config/environment.config.ts` | Feature switches for optional collectors (GCP, GitHub Runners), FinOps billing, alert channels (Email, Webhook, HPKE Push), OIDC claim mapping, and zero-secret runtime placement diagnostics. |

## 2. Elastic Runtime Topology: Single-Runtime to Dual-Cloud Failover

### Mode A: `single-runtime` (Cloudflare Free Tier Default)
- **Cloudflare Worker + D1**: Executes scheduled 5-minute availability probes, evaluates 2-tick incident open/resolve hysteresis, serves the embedded Light/Dark bilingual SPA (`web/`), and stores 90-day UTC daily rollups in D1.
- **D1 Quota Resilience**: Includes prepared-statement read optimization (`migrations/0004_d1_read_optimization.sql`), Cloudflare Cache API edge caching for anonymous `/api/status` requests, and signed stateless session fallback if D1 daily free-tier read quotas are exhausted.

### Mode B: `dual-cloud` (Active-Passive High Availability)
- **Primary Engine (GCP Cloud Run + Node 22 `node:sqlite` + GCS Atomic Snapshots)**: Serves live traffic and 5-minute probes with unrestricted local SQLite read throughput while persisting compressed atomic snapshots to Google Cloud Storage.
- **Edge Failover Gateway (Cloudflare Worker + Standby D1)**:
  - Proxies requests to `PRIMARY_ORIGIN` and automatically fails over to local Standby D1 (`X-OPL-Backend: fallback`) on upstream `502`/`503`/`504` or timeout.
  - Mirrors admin alert and billing mutations to Standby D1 asynchronously via `ctx.waitUntil`.
  - Guards scheduled cron runs: Edge cron stays passive while Primary `/api/health` is healthy and automatically takes over probing if Primary becomes unreachable.

## 3. Edge Capability Federation (`/internal/edge-capability`)

In `dual-cloud` deployments, credentials bound exclusively on Cloudflare Edge (such as Cloudflare `send_email` bindings, Resend fallback keys, APNs signing keys, or read-only cloud billing keys) do not need to be duplicated onto Cloud Run. Primary securely invokes `/internal/edge-capability` over constant-time Bearer authentication:

- `GET /internal/edge-capability`: Returns boolean capability readiness (`EdgeCapabilitiesSnapshot`) without exposing any secret values.
- `send_email`: Delivers via Cloudflare Email Service and automatically falls back per-recipient to Resend HTTPS API when Cloudflare free-tier destination verification rejects an unverified recipient.
- `send_apns`: Delivers pre-sealed RFC 9180 HPKE (`X25519` + `HKDF-SHA256` + `AES-256-GCM`) ciphertexts to Apple APNs; plaintext alert bodies are encrypted on Primary before crossing the edge boundary.
- `collect_tencent_billing` & `purge_edge_cache`: Bridges read-only billing snapshots and invalidates Cloudflare Edge public status caches after probe updates.

## 4. Extending Custom Collectors

Implement `ProbeCollectorProvider` or `BillingCollectorProvider` in `src/collectors/` and register it in `src/contracts/registry.ts`:

```ts
export interface ProbeCollectorProvider {
  readonly id: string;
  readonly dataSourceKey: string;
  isEnabled(caps: CapabilitiesConfig): boolean;
  isConfigured(env: Env, edgeCaps?: EdgeCapabilitiesSnapshot | null): boolean;
  collect(env: Env, nowIso: string, ctx: CollectorRunContext): Promise<CollectorExecutionResult>;
}
```

Disabled or unconfigured providers are skipped cleanly without degrading overall status health.

- **AutoCast Dual-Plane Error Contract & Fail-Safe Alert Rendering SSOT**: See `opl-content-matrix/docs/ERROR_CONTRACT_AND_STAGE_ROUTING_SSOT.md`.
