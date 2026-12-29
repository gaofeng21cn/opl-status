# AGENTS.md — AI Coding Agent Guide for `opl-status`

## Architecture Invariants

- **Three-Axis Decoupling**:
  - `config/endpoints.json` & `config/instance.config.ts`: Declarative service endpoints, regions, monitored hosts, and brand copy.
  - `config/deploy.config.json`: `"single-runtime"` (Cloudflare Worker + D1 only) or `"dual-cloud"` (GCP Cloud Run + GCS SQLite Primary with Cloudflare Worker + D1 Active-Passive Failover).
  - `config/capabilities.config.ts` & `src/contracts/providers.ts`: Feature switches and `ProbeCollectorProvider` / `BillingCollectorProvider` interfaces.
  - `config/environment.config.ts`: Server environment placement evaluator (returns boolean readiness and active host placement; **never** expose raw secret values).
- **Dual-Runtime Parity**:
  - Core handlers in `src/api.ts` and `src/storage.ts` run identically on Cloudflare Workers (D1) and Node.js 22+ (`node:sqlite` + GCS atomic snapshots in `src/node/server.ts`).
  - Keep Web Crypto (`crypto.subtle`) and standard `fetch` APIs runtime-neutral.
- **Zero Private Disclosure**:
  - Run `npm run check:public` before committing. Never introduce real personal domains, origin/LAN IPv4 addresses, cloud account/billing IDs, or credentials anywhere in code, docs, or tests (use RFC 2606 `*.example.com` / `*.example.test` and RFC 5737 `192.0.2.x`, `198.51.100.x`, `203.0.113.x`).
- **AutoCast Live Floor UX SSOT**:
  - Follow [`docs/autocast-live-floor-ux-ssot.md`](docs/autocast-live-floor-ux-ssot.md) for the 3-layer progressive-disclosure hierarchy and "zero impact, zero primary footprint" rule on `/autocast`.

## Local Verification Commands

```bash
npm run check:public
npm run typecheck
npm test
```
