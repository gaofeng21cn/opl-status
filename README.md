<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-status-logo-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-status-logo.webp" />
    <img src="assets/branding/opl-status-logo.webp" alt="OPL Status logo" width="132" decoding="async" />
  </picture>
</p>

<p align="center"><strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a></p>

<h1 align="center">OPL Status</h1>

<p align="center"><strong>A three-axis decoupled service status, multi-cloud FinOps billing, and HPKE end-to-end encrypted alerting platform.</strong></p>

**OPL Status** lets independent labs, solo builders, and engineering teams launch a zero-dependency public availability page and operations console on **Cloudflare's Free Tier (Workers + D1) in 3 minutes** — and seamlessly upgrade to a **GCP Cloud Run + Cloudflare Edge Dual-Cloud Active-Passive Failover** architecture purely through declarative configuration.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-status-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-status-overview.webp" />
    <img src="assets/branding/opl-status-overview.webp" alt="OPL Status Three-Axis Decoupled Architecture Overview" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

## Highlights

- **Config · Contract · Capability Decoupling**: Monitored endpoints (`config/endpoints.json`), deployment mode (`config/deploy.config.json`), capability toggles (`config/capabilities.config.ts`), and provider interfaces (`src/contracts/providers.ts`) are cleanly isolated from the core engine and SPA UI.
- **Zero-Cost Edge Start, Seamless Dual-Cloud Failover**: Runs standalone on Cloudflare Workers + D1 (`single-runtime`) out of the box. Switching to `dual-cloud` promotes Cloud Run (Node 22 `node:sqlite` + GCS atomic snapshots) to Primary while Cloudflare Edge automatically takes over live traffic and cron probes on `502`/`503` or upstream timeouts.
- **Zero-IdP Quick Admin Token Login + Standard OIDC**: Sign into the operations console immediately using `ADMIN_ACCESS_TOKEN` without setting up an external OAuth provider, or connect any standard OIDC + PKCE (`S256`) IdP with configurable string/array role claims (`role`, `groups`).
- **Smart Alert Fallbacks & HPKE Encrypted Push**: 2-tick incident hysteresis with cooldowns, Cloudflare Email Service with automatic per-recipient fallback to Resend HTTPS API, generic/Feishu Webhooks, and RFC 9180 HPKE (`X25519` + `AES-256-GCM`) end-to-end encrypted iOS APNs push notifications.
- **Bilingual Light/Dark Live Blueprint UI**: Single-bundle Light/Dark responsive UI, instant `中文 / EN` language toggle, 90-day UTC availability bars, DoH DNS drift detection, auto-generated interactive SVG topology canvas, and a zero-secret server runtime environment matrix.

## 3-Minute Quickstart (Cloudflare Free Tier)

Clone this repository and run `npm ci` (requires Node.js 22+), then generate your declarative config and deploy without touching TypeScript:

```bash
# 1. Generate brand & endpoint config in config/*.json
npm run init -- \
  --name "My Studio" \
  --origin "https://status.example.test" \
  --endpoints "Core API=https://api.example.test/healthz,Web Console=https://app.example.test/"
```

Create a Cloudflare D1 database, paste its `database_id` into `wrangler.jsonc`, apply SQL migrations, configure Worker Secrets (`SESSION_SECRET`, `INGEST_TOKEN`, and a 16+ character `ADMIN_ACCESS_TOKEN`), and deploy:

```bash
# 2. Create D1 database & apply SQL migrations
wrangler d1 create opl-status-db
npm run d1:migrate:remote

# 3. Build embedded SPA bundle & deploy to Cloudflare Workers
npm run build
npm run deploy
```

Open your Worker URL or custom domain to view the live status page, and click **Admin** in the top bar to sign in with `ADMIN_ACCESS_TOKEN`.

## Three-Axis Configuration Matrix

| File | Axis | Purpose |
| --- | --- | --- |
| `config/endpoints.json` | Data & Brand | Organization brand copy and public/private HTTP endpoints (`npm run init` target). |
| `config/instance.config.ts` | Instance Layout | Optional monitored host thresholds (`MONITORED_HOSTS`), FinOps baseline (`BILLING_BASELINE`), and section layouts. |
| `config/deploy.config.json` | Topology | `single-runtime` (Cloudflare Worker + D1) or `dual-cloud` (Cloud Run Primary + Cloudflare Edge Failover). |
| `config/capabilities.config.ts` | Capabilities | Feature switches for cloud collectors, billing adapters, HPKE push, OIDC role/group claims, and private topology. |
| `config/environment.config.ts` | Environment Contract | Evaluates Primary vs. Edge capability readiness with zero secret value exposure. |

## Optional Upgrades

- **Five-Mode Status Spaces: Multi-Member Shared Spaces & Encrypted Private Spaces**: Built-in `Public / Shared / Private` × `Viewer / Admin` 5-mode model. Platform admins can launch shared multi-member dashboards (e.g., `/spaces/lab-compute` for distributed GPU workstation groups without a dedicated internal portal) open to internal members as read-only viewers (with server-side token stripping, optional LAN IP masking, and declarative `retiredSharedSpaceSlugs` cleanup when retiring spaces) while delegating space-scoped `opls_...` probe tokens to specific maintainers without granting global FinOps admin rights — alongside each user's `sub`-bound `HKDF + AES-256-GCM` personal private space. Supports both zero-agent browser URL probes and the single-file `agents/private-probe.py` agent. See [Status Spaces Guide](docs/private-spaces.md).
- **Zero-Dependency Linux Host Telemetry Agent**: `agents/host-telemetry-agent.py` (pure Python 3 standard library) and its companion `agents/host-telemetry-agent.service` / `.timer` units push CPU load, available memory, disk free space, and network interface counters every 5 minutes to `/api/ingest/host` using `STATUS_INGEST_URL`, `STATUS_INGEST_TOKEN`, `STATUS_HOST_ID`, and `STATUS_HOST_REGION`.
- **Dual-Cloud Active-Passive Failover**: Switch `"architecture"` to `"dual-cloud"` in `config/deploy.config.json`, deploy the included `Dockerfile` to GCP Cloud Run (`npm run deploy:gcp`), and bind `PRIMARY_ORIGIN` + `PRIMARY_PROXY_SECRET` on Cloudflare Edge. Edge automatically federates email/APNs/billing capabilities via `/internal/edge-capability`, mirrors admin mutations to Standby D1, and fails over instantaneously during Primary maintenance or outages. See [Architecture Blueprint](docs/architecture.md).

## Sister Engine Architecture & Compute Snapshot Contract

**OPL Status** and [**OPL Ops Portal**](https://github.com/gaofeng21cn/opl-ops-portal) are homologous Apache-2.0 sister engines built on the same **Configuration · Provider · Capability** three-axis decoupling, zero-disclosure release gate (`npm run check:public`), and 48px **OPL Workbench** design tokens (`opl-brand-tokens.css`), purposefully split across orthogonal failure domains and runtimes:

| Dimension | `opl-status` (Outside-In Public Status & Deadman Sentinel) | `opl-ops-portal` (Inside-Out Datacenter Workbench) |
| --- | --- | --- |
| **Perspective & Failure Domain** | **Outside-In**: Runs on independent public cloud / edge infrastructure so availability pages and deadman alerts survive full datacenter power or WAN loss | **Inside-Out**: Runs inside an on-prem cluster edge gateway or local workstation SSH tunnel directly adjacent to private control planes |
| **Runtime Stack** | **TypeScript** on Cloudflare Workers + D1 (`single-runtime`) or GCP Cloud Run + Cloudflare Edge (`dual-cloud`) | **Zero-dependency Python 3.9+ stdlib** + vanilla ES Modules (`0` external `pip` or runtime `npm` packages for restricted/air-gapped Linux hosts) |
| **Core Responsibilities** | Public 90-day uptime & DoH DNS drift probes, multi-cloud FinOps billing, multi-tenant `AES-256-GCM` vaults, and deadman email / Webhook / RFC 9180 HPKE push alerts | Private Prometheus & Alertmanager triage, proportional 42U rack & switch port wiring (`#infra`), Slurm / GPU / storage ledger (`#compute`), and internal portal aggregation |

### Shared `compute-status` JSON Interoperability Contract

Both engines consume the exact same compute, tiered-storage, and per-member attribution JSON payload (`collectorHost`, `collectedAt`, `localNodes[]`, `pveHosts[]`, `storageVolumes[]`, `userResources[]`):

- **`localNodes[]` & `pveHosts[]`**: Control-plane foundation services (`category: "gateway" | "service" | "pve" | "nas"`) and per-host CPU, memory, and per-slot accelerator telemetry (`gpus[]` across NVIDIA CUDA, PPU, NPU, ROCm, or Apple Silicon), including `nodeMode: "interactive" | "inference_service"` workload decoupling so migratable inference services are distinguished cleanly from dispatchable general cards.
- **`storageVolumes[]` & `userResources[]`**: Shared distributed volumes (deduplicated via `sharedKey`) and local scratch disks with `poolRole` (`ai_primary`, `bio_active`, `cold_archive`, `local_scratch`), `readOnly`, and write-policy `guidance`, paired with per-member 3D attribution (`aiCardCount`, `aiVramUsedGib`, `cpuCoresUsed`, `memUsedGib`, `storageUsedGib`, `storageBreakdown[]`).
- **Seamless Topology Graduation**: Small workstation teams without an internal web portal can push this JSON directly to `opl-status` (`/api/ingest/home-infra` via `Bearer opls_...`) to host a multi-member Shared Space or encrypted Private Space. Dedicated on-prem HPC clusters can instead serve the exact same JSON purely over LAN to `opl-ops-portal` (`providers.computeStatus` -> `#compute` with cross-tab `#infra` 42U rack U-slot linking) and declaratively retire any legacy cloud shared space via `CapabilitiesConfig.extensions.homeInfra.retiredSharedSpaceSlugs` to prevent stale deadman alerts.

## Verification & Zero-Disclosure Gate

```bash
npm run check:public   # Blocks private domains, LAN/origin IPs, cloud billing IDs, and key blocks
npm run typecheck      # Strict TypeScript check
npm test               # Zero-leak scan + bundle build + hermetic Vitest suite
```

## Security & License

Please report vulnerabilities privately via GitHub Security Advisories. [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Licensed under the Apache License, Version 2.0. [LICENSE](LICENSE) · [Architecture](docs/architecture.md)
