# Compute Snapshot Contract v2 & Alignment Blueprint

> **Status**: Active Specification (Sister Engine Standard) · **Date**: 2026-12-22
> **Scope**: `opl-status` (outside-in public sentinel, status spaces & probe agent) — homologous with `opl-ops-portal/docs/compute-snapshot-contract-v2.md`
> **Privacy Rule**: This open-source repository MUST stay 100% free of private domains, LAN IPs, lab/organization names, private mount names, or personal identifiers (verified via `npm run check:public`). All examples use RFC 2606 (`*.example.test`) and RFC 5737 (`192.0.2.x`).

---

## 1. Purpose & Sister Engine Alignment

`opl-status` and `opl-ops-portal` share the same compute, tiered-storage, and member-attribution snapshot contract so teams can start with zero-portal WAN push into a Shared/Private Space (`/api/ingest/home-infra`) and later graduate cleanly to a LAN-only `opl-ops-portal` deployment without rewriting collectors.

Upgrading to **Compute Snapshot Contract v2** eliminates string-parsing fragility, duplicated GPU/storage heuristics, and lossy 1D usage aggregation across:
- `src/types.ts` (TypeScript contract types)
- `src/routes/home-infra.ts` (multi-collector federated merge)
- `web/home-infra/panels.ts` (shared compute coordination, storage pools & user resources UI)
- `agents/private-probe.py` (reference zero-dependency Linux/macOS probe agent)

### What Stays Untouched
- `single-runtime` (Cloudflare Workers + D1) and `dual-cloud` (Cloud Run + GCS SQLite + Edge failover) runtimes.
- Public HTTP/DoH drift probes, multi-cloud FinOps billing, `AES-256-GCM` tenant vaults, RFC 9180 HPKE push alerts, and `retiredSharedSpaceSlugs` cleanup.

---

## 2. Canonical Contract v2 Summary (`schemaVersion: 2`)

Every field is additive and forward-compatible with v1:

| Top-Level Field | Key Semantics |
| :--- | :--- |
| `schemaVersion` | Literal `2` for structured payloads (missing or `1` treated as legacy v1). |
| `domains` | Optional map `{ compute, scheduler, storage }`, each `{ collectedAt, status: "ok" \| "degraded" \| "stale" \| "unavailable", staleAfterSec, error? }`. Enables per-domain staleness instead of all-or-nothing outage banners. |
| `scheduler` | Optional structured scheduler block `{ kind, ok, state, summary, partitions[], nodes }`. Each partition carries `id`, `displayName`, `isDefault`, `isSubsetOf`, `kind`, `nodeIds[]`, `onlineNodes`, `totalNodes`, `allocCores`, `idleCores`, `totalCores`, `runningJobs`, `pendingJobs`, `preemptibleJobs`. |
| `hardwareGroups[]` | Mutually exclusive physical groups (`id`, `displayName`, `kind: "accelerator" \| "cpu"`, `nodeIds[]`, `specSummary`), decoupled from overlapping `scheduler.partitions[]`. |
| `nodes[]` | Canonical node list (producers mirror legacy `pveHosts[]` during transition). Adds `cpuUtilPct1m` distinct from `load1/5/15` and structured `scheduler` node state. |
| `gpus[]` | Adds authoritative `state: "free" \| "active" \| "hold" \| "service" \| "reserved" \| "offline"`, optional `utilPct10mAvg`, and structured `ownerDetails: [{ userId, displayName, vramMib, source, jobId?, serviceName? }]` (legacy `owners[]` kept as fallback). |
| `storageVolumes[]` | Adds structured display metadata: `shortTitle`, `fullTitle`, `capacityLabel`, `healthTag`, `onlineNodes`, `totalNodes` so UI code never parses brackets or mount strings via regex. |
| `userResources[]` | Removes truncation caps and carries 2D `hostUsage: Record<nodeId, { cpuCores, memGib, gpuCards, gpuVramMib, procCount, topCommand?, source? }>`. |

### Minimal Reference Payload

```json
{
  "schemaVersion": 2,
  "collectorHost": "probe-node-01.example.test",
  "collectedAt": "2026-12-22T05:00:00Z",
  "domains": {
    "compute": { "collectedAt": "2026-12-22T05:00:00Z", "status": "ok", "staleAfterSec": 600 },
    "storage": { "collectedAt": "2026-12-22T04:55:00Z", "status": "ok", "staleAfterSec": 1800 }
  },
  "hardwareGroups": [
    {
      "id": "hw-accel",
      "displayName": "Accelerator Pool",
      "kind": "accelerator",
      "nodeIds": ["gpu-node-01"],
      "specSummary": "1 node · 8 cards"
    }
  ],
  "nodes": [
    {
      "id": "gpu-node-01",
      "nodeId": "gpu-node-01",
      "hostName": "gpu-node-01",
      "displayName": "gpu-node-01 · 8x GPU (40 GB)",
      "roleLabel": "8x40GB GPU Node",
      "nodeMode": "interactive",
      "ip": "192.0.2.11",
      "ok": true,
      "state": "operational",
      "cpuCoresTotal": 64,
      "cpuUtilPct1m": 22.5,
      "load1": 14.4,
      "load5": 12.1,
      "load15": 9.8,
      "memAvailMib": 196608,
      "memTotalMib": 262144,
      "diskUsedPct": 31.0,
      "gpus": [
        {
          "index": 0,
          "name": "Example-GPU-40GB",
          "vendor": "nvidia",
          "state": "active",
          "utilPct": 78.0,
          "vramUsedMib": 24576.0,
          "vramTotalMib": 40960.0,
          "ownerDetails": [
            { "userId": "alice", "displayName": "Alice", "vramMib": 24576.0, "source": "cgroup_v2" }
          ]
        }
      ]
    }
  ],
  "storageVolumes": [
    {
      "id": "vol-pool-primary",
      "mount": "/mnt/pool-primary",
      "sharedKey": "shared:pool-primary",
      "poolRole": "ai_primary",
      "missionTag": "AI & Multimodal Primary Pool",
      "missionSummary": "Dedicated to imaging datasets, model weights, and checkpoints. Avoid spilling unrelated raw data here.",
      "capacityState": "healthy",
      "readOnly": false,
      "usedGib": 51200.0,
      "totalGib": 204800.0,
      "usedPct": 25.0,
      "shortTitle": "Pool Primary",
      "fullTitle": "Pool Primary (200.0 TiB)",
      "capacityLabel": "200.0 TiB",
      "healthTag": ""
    }
  ],
  "userResources": [
    {
      "userId": "alice",
      "user": "Alice · alice",
      "displayName": "Alice",
      "cpuCoresUsed": 16.0,
      "cpuPct": 1600.0,
      "memUsedGib": 24.0,
      "aiCardCount": 1,
      "aiVramUsedGib": 24.0,
      "storageUsedGib": 1024.0,
      "procCount": 8,
      "activeHosts": ["gpu-node-01"],
      "hostUsage": {
        "gpu-node-01": {
          "cpuCores": 16.0,
          "memGib": 24.0,
          "gpuCards": 1,
          "gpuVramMib": 24576.0,
          "procCount": 8,
          "topCommand": "python3",
          "source": "cgroup_v2"
        }
      }
    }
  ],
  "localNodes": [],
  "sites": [],
  "backups": []
}
```

---

## 3. Incremental Alignment Plan for `opl-status`

### Phase 1: Contract Types, Federated Merge Preservation & Zero-Regex UI
1. **`src/types.ts`**:
   - Add optional interfaces: `HomeInfraDomainStatus`, `HomeInfraSchedulerPartition`, `HomeInfraSchedulerNode`, `HomeInfraSchedulerSummary`, `HomeInfraHardwareGroup`, `HomeInfraGpuOwnerDetail`, `HomeInfraUserHostUsage`.
   - Extend `HomeInfraGpuVital`, `HomeInfraStorageVolume`, `HomeInfraUserResourceUsage`, `HomeInfraPveHostVitals`, and `HomeInfraPayload` strictly as optional properties so v1 payloads remain 100% valid.
2. **`src/routes/home-infra.ts` & `src/tenant/shared-spaces.ts`**:
   - Update `mergeCollectorSnapshots` so federated merges preserve:
     - per-host `cpuUtilPct1m`, `scheduler`, `gpus[].state`, `gpus[].utilPct10mAvg`, `gpus[].ownerDetails[]`;
     - per-volume structured titles (`shortTitle`, `fullTitle`, `capacityLabel`, `healthTag`, `onlineNodes`, `totalNodes`);
     - per-user merged `hostUsage[nodeId]` maps without overwriting distinct hosts reported by different collectors;
     - merged `domains` freshness (worst status and oldest `collectedAt` per domain) and `scheduler` / `hardwareGroups` when present.
   - Ensure viewer IP redaction in `src/tenant/shared-spaces.ts` masks `ip` / `sshCommand` on both `nodes[]` and legacy `pveHosts[]`.
3. **`web/home-infra/panels.ts`**:
   - Prefer `gpu.state` and `gpu.ownerDetails[]` over `parseOwnerToken` and duplicated client-side VRAM/utilization thresholds (keep v1 fallback for legacy payloads).
   - Prefer structured `storageVolumes[].{shortTitle,fullTitle,capacityLabel,healthTag}` over string regexes.
   - Slice per-host / per-partition user chips from `user.hostUsage[nodeId]` instead of showing cluster-wide totals.
   - Render domain-scoped staleness badges when `domains.storage` or `domains.scheduler` is degraded while `domains.compute` remains healthy.
4. **`agents/private-probe.py`**:
   - Emit `schemaVersion: 2`, `domains`, `hardwareGroups`, `gpus[].state`, `gpus[].ownerDetails[]`, structured `storageVolumes[]` titles, and per-host `userResources[].hostUsage`.
   - On Linux hosts with cgroup v2 (`/sys/fs/cgroup/cgroup.controllers`), prefer reading `cpu.stat` (`usage_usec` delta across ticks persisted locally) and `memory.current` for container/user attribution; keep clean fallback to `ps` on macOS, cgroup v1, or restricted environments.
   - Continue mirroring `pveHosts[]` and `owners[]` until v1 consumers are retired.

### Phase 3: Panel Modularization
- Split `web/home-infra/panels.ts` (2,078 lines) into focused modules under `web/home-infra/` (`compute-coordination.ts`, `storage-pools.ts`, `user-resources.ts`) while keeping existing exported entrypoints intact.

---

## 4. Verification Gates

Add unit tests covering:
1. `mergeCollectorSnapshots` preserving `hostUsage` across two federated collectors, merging `ownerDetails[]`, and computing per-domain worst freshness.
2. Viewer privacy masking across both `nodes[]` and legacy `pveHosts[]`.
3. v1 backward compatibility when `schemaVersion` is absent.
4. `agents/private-probe.py` emitting valid v2 fields (with cgroup v2 parser and fallback).

Mandatory verification commands:

```bash
npm run check:public   # Zero private domains, LAN IPs, or credentials
npm run typecheck      # Strict TypeScript check
npm test               # Full hermetic Vitest suite
```
