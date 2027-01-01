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
- **Internalized UI Alignment & Swiss-Grid `subgrid` Contract (3-Layer Defense)**:
  - **Layer 1 (Canonical Control & Surface Tokens in `web/styles/tokens.css` & `web/styles/chrome.css`)**: Use `--ui-h-pill` (`26px`), `--ui-h-btn-sm` (`28px`), `--ui-h-nav` / `--ui-h-btn` (`32px`), `--ui-h-tab` / `--ui-h-input` (`34px`), `--ui-h-deck-bar` (`44px`), and `--ac-glass-highlight` / `--ac-card-shadow-elevated`. Keep `.topbar` unified at `max-width: 1460px` across all routes so topbar items never wrap or jump horizontally between routes.
  - **Layer 2 (Static CSS + Rendered-DOM Slot Parity Gate: `npm run check:ui` + `tests/ui-alignment-contract.test.ts`)**:
    - Every `grid-template-rows: subgrid` rule MUST sit inside `@supports (grid-template-rows: subgrid)`, declare `grid-template-columns: minmax(0, 1fr)`, `grid-row: span N`, and `align-items: start`, and NEVER set `container` / `container-type` on the card itself (place container queries on inner slots).
    - Every rendered subgrid card MUST emit **exact `N` direct element children** across all data permutations and `zh-CN` / `en` locales (emit `.is-empty` placeholder slots or group variable sub-elements inside a single slot wrapper).
    - Every `repeat(auto-fit|auto-fill, minmax(...))` MUST clamp minimum track width with `min(<N>px, 100%)` for `320px` safety, and `web/**/*.ts` templates MUST NOT emit inline `style="...grid-template-columns..."`.
  - **Layer 3 (Multi-Route Headless Browser Pixel Geometry Gate: `npm run check:ui:browser`)**:
    - Audits all 8 routes (`/`, `/autocast`, `/autocast?view=factory`, `/home-infra`, `/fleet`, `/alerts`, `/spaces/:slug`, `/spaces/new`) × 6 viewports/themes/locales (`48` scenarios) for `0` horizontal overflows, `0` desktop topbar wraps, `<= 1px` sibling card slot Y-delta, and `<= 1px` toolbar button height delta.

## Local Verification Commands

```bash
npm run check:public
npm run check:ui
npm run typecheck
npm test
npm run check:ui:browser
```
