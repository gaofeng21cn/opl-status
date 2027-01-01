import type {
  HomeInfraDomainStatus,
  HomeInfraGpuVital,
  HomeInfraLocalNode,
  HomeInfraPveHostVitals,
  HomeInfraStoredSnapshot,
  HomeInfraUserHostUsage,
  HomeInfraUserResourceUsage,
} from "../../src/types.ts";
import { badgeClassForState, esc, infraStateLabel } from "../shared/format.ts";
import { localizeDynamicText, tr } from "../shared/i18n.ts";
import { nodeMetricsFromRecord } from "./layout.ts";

export const MASKED_IP_CN = "\u5df2\u9690\u85cf";
export const GENERIC_SVC_OWNERS = new Set(["\u516c\u5171\u63a8\u7406\u7f51\u5173", "\u516c\u5171\u63a8\u7406\u670d\u52a1"]);

export function resolveSnapshotHosts(snap: HomeInfraStoredSnapshot): HomeInfraPveHostVitals[] {
  return Array.isArray(snap.nodes) && snap.nodes.length > 0
    ? snap.nodes
    : Array.isArray(snap.pveHosts)
      ? snap.pveHosts
      : [];
}

export function classifyGpuCardState(
  g: HomeInfraGpuVital,
  isInferenceService: boolean,
): "service" | "free" | "hold" | "active" | "reserved" | "offline" {
  if (isInferenceService) return "service";
  const rawSt = String(g.state || "");
  if (rawSt) {
    if (rawSt === "service" || rawSt === "resident_service") return "service";
    if (rawSt === "free" || rawSt === "idle") return "free";
    if (rawSt === "hold") return "hold";
    if (rawSt === "reserved") return "reserved";
    if (rawSt === "offline") return "offline";
    return "active";
  }
  const util = typeof g.utilPct === "number" ? g.utilPct : 0;
  const vu = typeof g.vramUsedMib === "number" ? g.vramUsedMib : 0;
  const vt = typeof g.vramTotalMib === "number" ? g.vramTotalMib : 0;
  const vpct = vt > 0 ? (vu / vt) * 100 : 0;
  if (util <= 5 && (vpct >= 15 || vu >= 2048)) return "hold";
  if (util < 15 && vpct < 15) return "free";
  return "active";
}

function parseLegacyOwnerToken(raw: string): { user: string; gib: number } {
  const m = /^([^\s(]+)(?:\s*\(([\d.]+)G\))?/.exec(raw.trim());
  if (!m) return { user: raw.trim(), gib: 0 };
  return { user: m[1]!, gib: m[2] ? Number(m[2]) || 0 : 0 };
}

export function extractGpuCardOwners(
  g: HomeInfraGpuVital,
  fallbackVramMib: number,
): Array<{ userKey: string; label: string; gib: number; serviceName?: string }> {
  if (Array.isArray(g.ownerDetails) && g.ownerDetails.length > 0) {
    return g.ownerDetails
      .filter((od) => od && (od.userId || od.displayName || od.serviceName))
      .map((od) => {
        const uid = String(od.userId || od.serviceName || od.displayName || "").trim();
        const disp = String(od.displayName || od.serviceName || od.userId || uid).trim();
        const gib = typeof od.vramMib === "number" && od.vramMib > 0 ? od.vramMib / 1024 : fallbackVramMib / 1024;
        return {
          userKey: uid.toLowerCase(),
          label: disp,
          gib,
          ...(od.serviceName ? { serviceName: od.serviceName } : {}),
        };
      });
  }
  if (Array.isArray(g.owners) && g.owners.length > 0) {
    return g.owners.map((raw) => {
      const parsed = parseLegacyOwnerToken(raw);
      return {
        userKey: parsed.user.toLowerCase(),
        label: parsed.user,
        gib: parsed.gib || fallbackVramMib / 1024,
      };
    });
  }
  return [];
}

export function resolveUserUsageOnHost(
  u: HomeInfraUserResourceUsage,
  host: HomeInfraPveHostVitals,
): HomeInfraUserHostUsage | null {
  const candidates = [host.id, host.nodeId, host.hostName, host.collectorHost].filter(Boolean) as string[];
  if (u.hostUsage && typeof u.hostUsage === "object") {
    for (const key of candidates) {
      if (u.hostUsage[key]) return u.hostUsage[key]!;
    }
    const lowerMap = new Map(Object.entries(u.hostUsage).map(([k, v]) => [k.toLowerCase(), v]));
    for (const key of candidates) {
      const hit = lowerMap.get(key.toLowerCase());
      if (hit) return hit;
    }
    return null;
  }
  const keySet = new Set(candidates);
  if ((u.activeHosts ?? []).some((ah) => keySet.has(ah))) {
    return {
      cpuCores: u.cpuCoresUsed,
      memGib: u.memUsedGib,
      gpuCards: u.aiCardCount,
      gpuVramMib: u.aiVramUsedGib * 1024,
      procCount: u.procCount,
      ...(u.topCommand ? { topCommand: u.topCommand } : {}),
    };
  }
  return null;
}

export function renderDomainStalenessBadge(
  dom: HomeInfraDomainStatus | undefined,
  labelZh: string,
  labelEn: string,
): string {
  if (!dom || dom.status === "ok") return "";
  const statusZh = dom.status === "stale" ? "数据陈旧" : dom.status === "unavailable" ? "暂不可用" : "部分降级";
  const statusEn = dom.status === "stale" ? "Stale" : dom.status === "unavailable" ? "Unavailable" : "Degraded";
  return `<span class="badge badge-warn mono" title="${esc(dom.error || dom.collectedAt || "")}">${esc(
    tr(`${labelZh}${statusZh}`, `${labelEn} ${statusEn}`),
  )}</span>`;
}

function resolveServiceNodes(snap: HomeInfraStoredSnapshot): HomeInfraLocalNode[] {
  const fromLocal = (snap.localNodes ?? []).filter((n) => n.category === "service");
  if (fromLocal.length > 0) return fromLocal;
  const rawFoundation = (snap as unknown as { foundationServices?: HomeInfraLocalNode[] }).foundationServices;
  return Array.isArray(rawFoundation) ? rawFoundation : [];
}

export function renderClusterServicesStrip(
  snap: HomeInfraStoredSnapshot,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const svcNodes = resolveServiceNodes(snap);
  if (svcNodes.length === 0 || (!opts.isSharedCompute && svcNodes.length < 2)) {
    return "";
  }
  const okCount = svcNodes.filter((n) => n.ok).length;
  const roleKeySet = new Set(["\u89d2\u8272", "Role"]);
  const cardsHtml = svcNodes
    .map((n) => {
      const allMetrics = nodeMetricsFromRecord(n.metrics);
      const roleMetric = allMetrics.find((m) => roleKeySet.has(m.label));
      const detailMetrics = allMetrics.filter((m) => !roleKeySet.has(m.label)).slice(0, 3);
      const specsToShow = detailMetrics.length > 0 ? detailMetrics : allMetrics.slice(0, 3);
      const specsHtml = `<div class="cluster-service-specs${specsToShow.length === 0 ? " is-empty" : ""}">${specsToShow
        .map(
          (m) =>
            `<div class="cluster-service-spec-row"><span class="cluster-service-spec-k">${esc(m.label)}</span><strong class="cluster-service-spec-v mono">${esc(m.value)}</strong></div>`,
        )
        .join("")}</div>`;
      return `
        <article class="cluster-service-card" data-jump-tab="home" data-jump-node="${esc(n.id)}" tabindex="0" role="button" title="${esc(tr("点击在下方拓扑图中查看此公共服务详情", "Click to inspect this shared service in the topology"))}">
          <div class="cluster-service-head">
            <div class="cluster-service-title-wrap">
              <span class="status-dot status-${esc(n.state)}"></span>
              <strong class="cluster-service-title">${esc(localizeDynamicText(n.name))}</strong>
            </div>
            <span class="badge ${badgeClassForState(n.state)}">${esc(infraStateLabel(n.state))}</span>
          </div>
          <div class="cluster-service-meta">
            <span class="resource-id-sub mono">${esc(localizeDynamicText(n.ip))}</span>
            ${roleMetric ? `<span class="inv-kind-pill inv-kind-service">${esc(roleMetric.value)}</span>` : ""}
          </div>
          <div class="cluster-service-summary">${esc(localizeDynamicText(n.summary))}</div>
          ${specsHtml}
        </article>`;
    })
    .join("");

  return `
    <section class="section-card" aria-label="${esc(tr("集群公共底座与统一调度状态", "Cluster Control Plane & Shared Services"))}">
      <div class="inv-header" style="margin-bottom:10px">
        <div>
          <h2>${esc(tr("集群公共底座与统一调度状态", "Cluster Control Plane & Shared Services"))}</h2>
          <p class="region-subtitle">${esc(tr("Slurm 统一作业调度与记账、FreeIPA 双主统一身份、边界出网代理及双模型公共推理网关实时健康", "Live health of Slurm unified scheduling, dual-master FreeIPA identity, edge proxy, and dual-model public inference gateway"))}</p>
        </div>
        <span class="badge ${okCount === svcNodes.length ? "badge-ok" : "badge-warn"}">${okCount}/${svcNodes.length} ${esc(tr("在线", "Online"))}</span>
      </div>
      <div class="cluster-services-grid">${cardsHtml}</div>
    </section>
  `;
}

export function renderClusterCoordinationSection(
  snap: HomeInfraStoredSnapshot,
  opts: { isSharedCompute?: boolean; hostFilter?: "all" | "idle_gpu" | "attention" } = {},
): string {
  const hosts = resolveSnapshotHosts(snap);
  const hasGpuHost = hosts.some((h) => (h.gpus?.length ?? 0) > 0);
  if (hosts.length === 0 || (!opts.isSharedCompute && !hasGpuHost)) {
    return "";
  }

  const users = Array.isArray(snap.userResources) ? snap.userResources : [];

  const analyzed = hosts.map((h) => {
    const isInferenceService = h.nodeMode === "inference_service";
    const gpus = Array.isArray(h.gpus) ? h.gpus : [];
    const discrete = gpus.filter((g) => g.vendor !== "apple");
    const appleGpu = gpus.find((g) => g.vendor === "apple");

    let freeCards = 0;
    let idleHoldCards = 0;
    let serviceCards = 0;
    let freeVramMib = 0;
    let usedVramMib = 0;
    let totalVramMib = 0;
    let utilSum = 0;

    const activeByOwner = new Map<string, { label: string; cards: number; gib: number; maxUtil: number }>();
    const holdByOwner = new Map<string, { label: string; cards: number; gib: number; util: number }>();

    for (const g of discrete) {
      const util = typeof g.utilPct === "number" ? g.utilPct : 0;
      const vu = typeof g.vramUsedMib === "number" ? g.vramUsedMib : 0;
      const vt = typeof g.vramTotalMib === "number" ? g.vramTotalMib : 0;
      totalVramMib += vt;
      usedVramMib += vu;
      freeVramMib += Math.max(0, vt - vu);
      utilSum += util;

      const cardState = classifyGpuCardState(g, isInferenceService);
      if (cardState === "service") {
        serviceCards += 1;
        continue;
      }
      if (cardState === "free") {
        freeCards += 1;
        continue;
      }
      const isLowUtilHold = cardState === "hold";
      if (isLowUtilHold) {
        idleHoldCards += 1;
      }

      const owners = extractGpuCardOwners(g, vu);
      for (const ow of owners) {
        if (isLowUtilHold) {
          const cur = holdByOwner.get(ow.userKey) ?? { label: ow.label, cards: 0, gib: 0, util };
          cur.cards += 1;
          cur.gib += ow.gib;
          cur.util = Math.max(cur.util, util);
          holdByOwner.set(ow.userKey, cur);
        } else {
          const cur = activeByOwner.get(ow.userKey) ?? { label: ow.label, cards: 0, gib: 0, maxUtil: 0 };
          cur.cards += 1;
          cur.gib += ow.gib;
          cur.maxUtil = Math.max(cur.maxUtil, util);
          activeByOwner.set(ow.userKey, cur);
        }
      }
    }

    const avgUtil = discrete.length > 0 ? utilSum / discrete.length : 0;
    const effCpuPct = typeof h.cpuUtilPct1m === "number" ? h.cpuUtilPct1m : h.cpuPct;

    const totalCores =
      typeof h.cpuCoresTotal === "number" && h.cpuCoresTotal > 0
        ? h.cpuCoresTotal
        : h.load1 > 0 && typeof effCpuPct === "number" && effCpuPct > 2
          ? Math.max(1, Math.round(h.load1 / (effCpuPct / 100)))
          : 0;
    const usedCores =
      totalCores > 0 && typeof effCpuPct === "number"
        ? (totalCores * Math.min(100, Math.max(0, effCpuPct))) / 100
        : Math.max(0, h.load1 || 0);
    const freeCores = Math.max(0, Math.round(totalCores - usedCores));
    const freeMemGib = h.memTotalMib > 0 ? Math.max(0, h.memAvailMib / 1024) : 0;
    const totalMemGib = h.memTotalMib > 0 ? h.memTotalMib / 1024 : 0;

    const hostCpuByUserKey = new Map<string, { label: string; usage: HomeInfraUserHostUsage }>();
    if (!isInferenceService) {
      for (const u of users) {
        const hu = resolveUserUsageOnHost(u, h);
        if (!hu) continue;
        const keys = [u.userId, u.account, u.displayName, u.user]
          .filter(Boolean)
          .map((s) => String(s).trim().toLowerCase());
        const primaryKey = keys[0] || String(u.user || "").trim().toLowerCase();
        hostCpuByUserKey.set(primaryKey, { label: u.displayName || u.user, usage: hu });
        for (const k of keys) {
          if (!hostCpuByUserKey.has(k)) {
            hostCpuByUserKey.set(k, { label: u.displayName || u.user, usage: hu });
          }
        }
      }
    }
    const cpuHeavyUsers = isInferenceService
      ? []
      : users
          .map((u) => ({ u, hu: resolveUserUsageOnHost(u, h) }))
          .filter(({ u, hu }) => {
            if (!hu) return false;
            const uKeys = [u.userId, u.account, u.displayName, u.user]
              .filter(Boolean)
              .map((s) => String(s).trim().toLowerCase());
            const alreadyGpuOwner = uKeys.some((k) => activeByOwner.has(k) || holdByOwner.has(k));
            return !alreadyGpuOwner && (hu.cpuCores >= 1 || hu.memGib >= 8);
          })
          .slice(0, 4);

    let tierRank = 5;
    let statusBadgeHtml = `<span class="badge badge-neutral">${esc(tr("满载运行中", "At Capacity"))}</span>`;
    if (!h.ok) {
      tierRank = 6;
      statusBadgeHtml = `<span class="badge badge-bad">${esc(tr("节点离线", "Node Offline"))}</span>`;
    } else if (isInferenceService) {
      tierRank = 4;
      statusBadgeHtml = `<span class="inv-kind-pill inv-kind-service">${esc(tr("公共推理常驻 · 调 API 免抢卡", "Public Inference Service · Use API"))}</span>`;
    } else if (discrete.length > 0 && freeCards > 0) {
      tierRank = 1;
      statusBadgeHtml = `<span class="badge badge-ok">${esc(tr(`有空闲卡 · 可直接投递 (${freeCards}/${discrete.length})`, `Ready · ${freeCards}/${discrete.length} GPUs Free`))}</span>`;
    } else if (discrete.length > 0 && idleHoldCards > 0) {
      tierRank = 2;
      statusBadgeHtml = `<span class="badge badge-warn">${esc(tr(`卡满 · ${idleHoldCards} 卡低算力占显存可协调`, `Full · ${idleHoldCards} Idle VRAM Hold (Coordinatable)`))}</span>`;
    } else if (discrete.length === 0 && (freeCores >= 8 || (totalCores > 0 && freeCores / totalCores >= 0.25))) {
      tierRank = 3;
      statusBadgeHtml = `<span class="badge badge-ok">${esc(appleGpu ? tr("统一内存可用", "Unified Memory Ready") : tr("CPU 算力充裕", "CPU Headroom Ready"))}</span>`;
    }

    const occupantChips: string[] = [];
    if (isInferenceService) {
      const svcText = localizeDynamicText(
        h.serviceSummary || tr("公共大模型推理服务常驻", "Dedicated Public LLM Inference Service"),
      );
      occupantChips.push(`<span class="inv-kind-pill inv-kind-service mono">${esc(svcText)}</span>`);
    }
    for (const [ukey, info] of holdByOwner.entries()) {
      const dispUser = localizeDynamicText(info.label);
      const coCpu = hostCpuByUserKey.get(ukey)?.usage;
      const cpuSuffix =
        coCpu && (coCpu.cpuCores >= 1 || coCpu.memGib >= 8)
          ? tr(` + ${coCpu.cpuCores.toFixed(1)}核/${coCpu.memGib.toFixed(0)}G`, ` + ${coCpu.cpuCores.toFixed(1)}c/${coCpu.memGib.toFixed(0)}G`)
          : "";
      occupantChips.push(
        `<span class="badge badge-warn mono" title="${esc(tr("显存已占用但算力利用率低，可联系该成员确认是否释放", "VRAM allocated with low compute utilization; contact owner to coordinate release"))}">${esc(
          tr(
            `${dispUser} · 占${info.cards}卡 ${info.gib.toFixed(1)}G (算力${info.util.toFixed(0)}%·可协调)${cpuSuffix}`,
            `${dispUser} · ${info.cards} GPU ${info.gib.toFixed(1)}G (util ${info.util.toFixed(0)}% · idle hold)${cpuSuffix}`,
          ),
        )}</span>`,
      );
    }
    for (const [ukey, info] of activeByOwner.entries()) {
      const dispUser = localizeDynamicText(info.label);
      const coCpu = hostCpuByUserKey.get(ukey)?.usage;
      const cpuSuffix =
        coCpu && (coCpu.cpuCores >= 1 || coCpu.memGib >= 8)
          ? tr(` + ${coCpu.cpuCores.toFixed(1)}核/${coCpu.memGib.toFixed(0)}G`, ` + ${coCpu.cpuCores.toFixed(1)}c/${coCpu.memGib.toFixed(0)}G`)
          : "";
      occupantChips.push(
        `<span class="badge badge-neutral mono">${esc(
          tr(
            `${dispUser} · ${info.cards}卡 ${info.gib.toFixed(1)}G (算力${info.maxUtil.toFixed(0)}%)${cpuSuffix}`,
            `${dispUser} · ${info.cards} GPU ${info.gib.toFixed(1)}G (util ${info.maxUtil.toFixed(0)}%)${cpuSuffix}`,
          ),
        )}</span>`,
      );
    }
    for (const { u, hu } of cpuHeavyUsers) {
      if (!hu) continue;
      const dispUser = localizeDynamicText(u.displayName || u.user);
      occupantChips.push(
        `<span class="badge badge-neutral mono">${esc(
          tr(
            `${dispUser} · ${hu.cpuCores.toFixed(1)}核/${hu.memGib.toFixed(0)}G${hu.topCommand ? ` (${hu.topCommand})` : ""}`,
            `${dispUser} · ${hu.cpuCores.toFixed(1)}c/${hu.memGib.toFixed(0)}G${hu.topCommand ? ` (${hu.topCommand})` : ""}`,
          ),
        )}</span>`,
      );
    }

    const aiFreeCell =
      isInferenceService && discrete.length > 0
        ? `<div class="coord-metric-stack"><strong>${esc(tr(`常驻服务 (${discrete.length} 卡)`, `Service (${discrete.length} GPUs)`))}</strong><div class="resource-id-sub mono">${esc(tr(`均载 ${avgUtil.toFixed(0)}% · 显存 ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`, `Avg ${avgUtil.toFixed(0)}% · VRAM ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`))}</div></div>`
        : discrete.length > 0
          ? `<div class="coord-metric-stack"><strong>${esc(tr(`空闲 ${freeCards} / ${discrete.length} 卡`, `${freeCards} / ${discrete.length} Free`))}</strong><div class="resource-id-sub mono">${esc(tr(`余 ${(freeVramMib / 1024).toFixed(1)} / ${(totalVramMib / 1024).toFixed(0)} GiB 显存`, `${(freeVramMib / 1024).toFixed(1)} / ${(totalVramMib / 1024).toFixed(0)} GiB VRAM free`))}</div></div>`
          : appleGpu && typeof appleGpu.vramTotalMib === "number" && typeof appleGpu.vramUsedMib === "number"
            ? `<span>${esc(tr(`统一内存余 ${Math.max(0, (appleGpu.vramTotalMib - appleGpu.vramUsedMib) / 1024).toFixed(0)} GiB`, `${Math.max(0, (appleGpu.vramTotalMib - appleGpu.vramUsedMib) / 1024).toFixed(0)} GiB Unified Free`))}</span>`
            : `<span style="color:var(--text-muted)">${esc(tr("纯 CPU 节点", "CPU Only"))}</span>`;

    const cpuFreeCell =
      totalCores > 0
        ? `<div class="coord-metric-stack"><strong>${esc(tr(`余 ~${freeCores} / ${totalCores} 核`, `~${freeCores} / ${totalCores} Cores Free`))}</strong><div class="resource-id-sub mono">${esc(tr(`余 ${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB 内存`, `${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB RAM free`))}</div></div>`
        : totalMemGib > 0
          ? `<span>${esc(tr(`余 ${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB 内存`, `${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB RAM free`))}</span>`
          : `--`;

    return {
      host: h,
      isInferenceService,
      tierRank,
      freeCards,
      idleHoldCards,
      serviceCards,
      freeVramMib,
      freeCores,
      statusBadgeHtml,
      aiFreeCell,
      cpuFreeCell,
      occupantsHtml:
        occupantChips.length > 0
          ? `<div class="coord-chip-list">${occupantChips.join("")}</div>`
          : h.ok
            ? `<span style="color:var(--text-muted)">${esc(tr("当前无重度占用进程", "No heavy processes running"))}</span>`
            : `<span style="color:var(--text-muted)">${esc(tr("心跳超时", "Heartbeat stale"))}</span>`,
    };
  });

  analyzed.sort((a, b) => {
    if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank;
    if (b.freeCards !== a.freeCards) return b.freeCards - a.freeCards;
    if (b.idleHoldCards !== a.idleHoldCards) return b.idleHoldCards - a.idleHoldCards;
    if (b.freeVramMib !== a.freeVramMib) return b.freeVramMib - a.freeVramMib;
    return b.freeCores - a.freeCores;
  });

  const totalFreeCards = analyzed.filter((x) => x.host.ok).reduce((s, x) => s + x.freeCards, 0);
  const totalHoldCards = analyzed.filter((x) => x.host.ok).reduce((s, x) => s + x.idleHoldCards, 0);
  const totalServiceCards = analyzed.filter((x) => x.host.ok).reduce((s, x) => s + x.serviceCards, 0);

  const idleGpuHostsCount = analyzed.filter((x) => x.host.ok && x.freeCards > 0).length;
  const attentionHostsCount = analyzed.filter(
    (x) => !x.host.ok || x.host.state !== "operational" || x.idleHoldCards > 0,
  ).length;
  const activeHostFilter = opts.hostFilter ?? "all";
  const visibleRows = analyzed.filter((x) => {
    if (activeHostFilter === "idle_gpu") return x.host.ok && x.freeCards > 0;
    if (activeHostFilter === "attention") {
      return !x.host.ok || x.host.state !== "operational" || x.idleHoldCards > 0;
    }
    return true;
  });

  const hostFilterPillsHtml =
    analyzed.length > 1
      ? `<div style="display:inline-flex;gap:5px;flex-wrap:wrap" role="tablist" aria-label="${esc(tr("算力节点快速筛选", "Filter Compute Nodes"))}">
          <button type="button" class="btn btn-sm ${activeHostFilter === "all" ? "btn-toggle-active" : ""}" data-coord-host-filter="all">${esc(tr(`全部 (${analyzed.length})`, `All (${analyzed.length})`))}</button>
          <button type="button" class="btn btn-sm ${activeHostFilter === "idle_gpu" ? "btn-toggle-active" : ""}" data-coord-host-filter="idle_gpu">${esc(tr(`有空闲卡 (${idleGpuHostsCount})`, `Idle GPU (${idleGpuHostsCount})`))}</button>
          <button type="button" class="btn btn-sm ${activeHostFilter === "attention" ? "btn-toggle-active" : ""}" data-coord-host-filter="attention">${esc(tr(`可协调/异常 (${attentionHostsCount})`, `Hold / Alert (${attentionHostsCount})`))}</button>
        </div>`
      : "";

  const rowsHtml =
    visibleRows.length > 0
      ? visibleRows
          .map((row) => {
            const showSshBtn = Boolean(row.host.sshCommand && row.host.ip !== MASKED_IP_CN && row.host.ok);
            const sshBtnHtml = showSshBtn
              ? `<button type="button" class="btn-copy-ssh mono" data-copy-text="${esc(row.host.sshCommand!)}" title="${esc(tr("一键复制 SSH 登录命令", "Copy SSH login command"))}">${esc(row.host.sshCommand!)}</button>`
              : "";
            const isSlurmHost = Boolean(row.host.scheduler?.partitions?.length) || /slurm/i.test(row.host.roleLabel ?? "");
            const slurmPillHtml = isSlurmHost
              ? `<span class="inv-kind-pill inv-kind-lxc mono" title="${esc(tr("已纳管至 Slurm 统一作业队列，推荐通过 sbatch / srun 投递多核任务", "Managed by Slurm unified scheduler; submit multi-core jobs via sbatch / srun"))}">sbatch / srun</span>`
              : "";
            const roleCls = row.isInferenceService ? "inv-kind-service" : "inv-kind-host";
            return `
      <tr class="inventory-row" data-jump-tab="home" data-jump-node="${esc(row.host.nodeId)}" tabindex="0" title="${esc(tr("点击定位至该节点详情", "Click to locate node details"))}">
        <th scope="row">
          <div class="inv-name-cell">
            <span class="status-dot status-${esc(row.host.state)}"></span>
            <div style="min-width:0">
              <div class="inv-name-line">
                <strong>${esc(localizeDynamicText(row.host.displayName))}</strong>
                ${row.host.roleLabel ? `<span class="inv-kind-pill ${roleCls}">${esc(localizeDynamicText(row.host.roleLabel))}</span>` : ""}
              </div>
              <div class="resource-id-sub mono" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span>${esc(row.host.hostName)} · ${esc(localizeDynamicText(row.host.ip))}</span>
                ${sshBtnHtml}
                ${slurmPillHtml}
              </div>
            </div>
          </div>
        </th>
        <td data-label="${esc(tr("可投递状态", "Availability"))}" class="coord-metric-col">${row.statusBadgeHtml}</td>
        <td data-label="${esc(tr("空闲加速卡", "Free GPUs"))}" class="mono coord-metric-col">${row.aiFreeCell}</td>
        <td data-label="${esc(tr("空闲 CPU / 内存", "Free CPU / RAM"))}" class="mono coord-metric-col">${row.cpuFreeCell}</td>
        <td data-label="${esc(tr("当前占用人与协调线索", "Active Owners & Coordination"))}">${row.occupantsHtml}</td>
      </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">${esc(tr("当前筛选条件下无匹配算力节点", "No compute nodes match the active filter"))}</td></tr>`;

  return `
    <section class="section-card" aria-label="${esc(tr("算力空闲速查与成员协调看板", "Compute Availability & Member Coordination Board"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("算力空闲速查与成员协调看板", "Compute Availability & Member Coordination Board"))}</h2>
          <p class="region-subtitle">${esc(tr("按可用空闲资源优先排序，直接展示哪台机器现在能上任务、一键复制 SSH 直连命令，并把公共推理网关与交互训练池清晰解耦", "Ranked by available free capacity with one-click SSH copy, separating dedicated public inference gateways from interactive training nodes"))}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${renderDomainStalenessBadge(snap.domains?.compute, "算力", "Compute")}
          ${renderDomainStalenessBadge(snap.domains?.scheduler, "调度", "Scheduler")}
          ${hostFilterPillsHtml}
          <span class="badge ${totalFreeCards > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`立即可用 ${totalFreeCards} 训练卡`, `${totalFreeCards} Training GPUs Free`))}</span>
          ${totalHoldCards > 0 ? `<span class="badge badge-warn">${esc(tr(`低算力占显存 ${totalHoldCards} 卡（可协调）`, `${totalHoldCards} Idle VRAM Hold (Coordinatable)`))}</span>` : ""}
          ${totalServiceCards > 0 ? `<span class="inv-kind-pill inv-kind-service">${esc(tr(`公共推理常驻 ${totalServiceCards} 卡`, `${totalServiceCards} Dedicated Inference GPUs`))}</span>` : ""}
        </div>
      </div>
      <div class="table-wrapper" tabindex="0">
        <table class="billing-table home-inventory-table compute-coord-table">
          <thead>
            <tr>
              <th>${esc(tr("算力节点与 SSH 直连", "Compute Node & SSH"))}</th>
              <th>${esc(tr("当前可投递状态", "Scheduling Status"))}</th>
              <th>${esc(tr("AI 卡与显存状态", "GPUs & VRAM"))}</th>
              <th>${esc(tr("空闲 CPU 与内存", "Free CPU & RAM"))}</th>
              <th>${esc(tr("被占资源归属与服务说明", "Resource Owners & Service Info"))}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;
}
