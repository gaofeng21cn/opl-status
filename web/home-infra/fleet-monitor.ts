import type {
  HealthState,
  HomeInfraGpuVital,
  HomeInfraHostPowerState,
  HomeInfraPveHostVitals,
  HomeInfraStoredSnapshot,
} from "../../src/types.ts";
import {
  badgeClassForState,
  esc,
  fmtLocalTime,
  guestStatusLabel,
  infraStateLabel,
} from "../shared/format.ts";
import { localizeDynamicText, pickLocale, tr } from "../shared/i18n.ts";
import { MASKED_IP_CN, resolveSnapshotHosts } from "./compute-coordination.ts";
import { fmtStorageGib } from "./storage-pools.ts";
import { type ResolvedTenantTopology, resolveEffectiveTopology } from "./topology-config.ts";
import type { FleetHostFilter } from "./types.ts";

export function isAppleGpu(g: HomeInfraGpuVital): boolean {
  return g.vendor === "apple" || /^apple\b/i.test((g.name || "").trim());
}

export function resolveHostEffectivePowerState(host: HomeInfraPveHostVitals): HomeInfraHostPowerState {
  if (host.powerState === "sleeping") return "sleeping";
  if (host.powerState === "offline") return "offline";
  if (host.powerState === "online") return host.ok ? "online" : "offline";
  return host.ok ? "online" : "offline";
}

export function shouldRenderFleetHostMonitor(
  snap: HomeInfraStoredSnapshot,
  opts: { isComputeClusterMode: boolean },
): boolean {
  if (opts.isComputeClusterMode) return false;
  const hosts = resolveSnapshotHosts(snap);
  if (hosts.length === 0) return false;
  return hosts.some(
    (h) =>
      Boolean(h.powerState) ||
      Boolean(h.remoteUrl) ||
      Boolean(h.chipModel) ||
      typeof h.netRxMbps === "number" ||
      typeof h.diskFreeGib === "number" ||
      (h.gpus?.length ?? 0) > 0,
  );
}

function isStorageOrHypervisorHost(host: HomeInfraPveHostVitals): boolean {
  if ((host.guests?.length ?? 0) > 0) return true;
  const group = `${host.hardwareGroup ?? ""} ${host.osLabel ?? ""} ${host.id ?? ""}`.toLowerCase();
  return (
    group.includes("storage") ||
    group.includes("nas") ||
    group.includes("dsm") ||
    group.includes("synology") ||
    group.includes("hypervisor") ||
    group.includes("pve")
  );
}

function isGpuOrPersonalComputeHost(host: HomeInfraPveHostVitals): boolean {
  if (isStorageOrHypervisorHost(host)) return false;
  if ((host.gpus?.length ?? 0) > 0) return true;
  const group = (host.hardwareGroup ?? "").toLowerCase();
  if (group.includes("gpu") || group.includes("apple") || group.includes("compute")) return true;
  return !isStorageOrHypervisorHost(host);
}

function fmtCompactDurationSec(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const totalMin = Math.floor(seconds / 60);
  const days = Math.floor(totalMin / 1440);
  const hrs = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return tr(`${days}天 ${hrs}小时`, `${days}d ${hrs}h`);
  if (hrs > 0) return tr(`${hrs}小时 ${mins}分`, `${hrs}h ${mins}m`);
  return tr(`${Math.max(1, mins)}分钟`, `${Math.max(1, mins)}m`);
}

function fmtSleepingElapsed(sleepingSince: string | null | undefined, refIso: string): string {
  if (!sleepingSince) return "";
  const sinceMs = Date.parse(sleepingSince);
  const refMs = Date.parse(refIso);
  if (!Number.isFinite(sinceMs)) return "";
  const nowMs = Number.isFinite(refMs) ? Math.max(refMs, sinceMs) : Date.now();
  const elapsedSec = Math.max(0, Math.round((nowMs - sinceMs) / 1000));
  return fmtCompactDurationSec(elapsedSec);
}

export function fmtNetThroughput(mbps: number | null | undefined): string {
  if (typeof mbps !== "number" || !Number.isFinite(mbps) || mbps < 0) return "--";
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbps`;
  if (mbps >= 10) return `${mbps.toFixed(1)} Mbps`;
  return `${mbps.toFixed(2)} Mbps`;
}

function renderMemoryPressurePill(pressure: string | null | undefined): string {
  if (!pressure) return "";
  const norm = pressure.trim().toLowerCase();
  if (norm === "critical" || norm === "4") {
    return `<span class="badge badge-bad">${esc(tr("内存压力高", "Mem Critical"))}</span>`;
  }
  if (norm === "warn" || norm === "warning" || norm === "2") {
    return `<span class="badge badge-warn">${esc(tr("内存压力偏高", "Mem Warn"))}</span>`;
  }
  return `<span class="badge badge-ok">${esc(tr("内存压力正常", "Pressure Normal"))}</span>`;
}

function stripHypervisorRoleSuffix(name: string): string {
  return name.replace(/^([A-Za-z0-9-]+ #\d+)\s+\S+$/u, "$1");
}

function resolveCanonicalHostDisplay(
  host: HomeInfraPveHostVitals,
  resolved: ResolvedTenantTopology,
): { title: string; model: string } {
  const cfg = resolved.home;
  if (host.nodeId === cfg.r76s1.id || host.id === cfg.r76s1.assetId) {
    return {
      title: stripHypervisorRoleSuffix(localizeDynamicText(cfg.r76s1.defaultName)),
      model: localizeDynamicText(cfg.r76s1.defaultModel),
    };
  }
  if (host.nodeId === cfg.r76s2.id || host.id === cfg.r76s2.assetId) {
    return {
      title: stripHypervisorRoleSuffix(localizeDynamicText(cfg.r76s2.defaultName)),
      model: localizeDynamicText(cfg.r76s2.defaultModel),
    };
  }
  const picked = pickLocale(host.displayName, host.displayNameEn);
  return {
    title: localizeDynamicText(picked || host.hostName || host.id),
    model: host.chipModel ? localizeDynamicText(host.chipModel) : "",
  };
}

/**
 * Deterministic spatial ordering across the Fleet grid:
 * - Honors explicit `sortOrder` when reported by collector (Row 1: Flagship + Dual CUDA, Row 2: Macs, Row 3: Lab + Home NAS, Row 4: Lab NAS + PVE).
 * - Never reshuffles card positions when a workstation transitions between `online` and `sleeping`.
 */
export function sortFleetHosts(hosts: HomeInfraPveHostVitals[]): HomeInfraPveHostVitals[] {
  const resolveOrder = (h: HomeInfraPveHostVitals): number => {
    if (typeof h.sortOrder === "number" && Number.isFinite(h.sortOrder)) {
      return h.sortOrder;
    }
    if ((h.guests?.length ?? 0) > 0) return 110;
    const hasDiscrete = (h.gpus ?? []).some((g) => !isAppleGpu(g));
    const hasApple = (h.gpus ?? []).some((g) => isAppleGpu(g));
    if (h.isCollector && !isStorageOrHypervisorHost(h)) return 15;
    if (hasDiscrete) return 25;
    if (hasApple) return 45;
    if (!isStorageOrHypervisorHost(h)) return 85;
    return 95;
  };
  return [...hosts].sort((a, b) => {
    const oDiff = resolveOrder(a) - resolveOrder(b);
    if (oDiff !== 0) return oDiff;
    return (a.nodeId || a.id).localeCompare(b.nodeId || b.id, "en", { numeric: true });
  });
}

function renderUniformAccelSlot(
  host: HomeInfraPveHostVitals,
  canonModel: string,
  powerState: HomeInfraHostPowerState,
): string {
  const gpus = Array.isArray(host.gpus) ? host.gpus : [];
  const isSleeping = powerState === "sleeping";
  const isOffline = powerState === "offline";
  const isDormant = isSleeping || isOffline;

  if (gpus.length > 0) {
    const g0 = gpus[0]!;
    const apple = isAppleGpu(g0);
    const gpuCount = gpus.length;
    const utilSamples = gpus
      .map((g) => (typeof g.utilPct === "number" ? Math.max(0, Math.min(100, g.utilPct)) : null))
      .filter((v): v is number => v !== null);
    const avgUtil =
      utilSamples.length > 0 ? utilSamples.reduce((a, b) => a + b, 0) / utilSamples.length : null;
    const sumVramUsed = gpus.reduce((a, g) => a + (typeof g.vramUsedMib === "number" && g.vramUsedMib >= 0 ? g.vramUsedMib : 0), 0);
    const sumVramTot = gpus.reduce((a, g) => a + (typeof g.vramTotalMib === "number" && g.vramTotalMib > 0 ? g.vramTotalMib : 0), 0);
    const hasUsedVram = sumVramTot > 0 && gpus.some((g) => typeof g.vramUsedMib === "number" && g.vramUsedMib >= 0);
    const vramPct = hasUsedVram ? Math.max(0, Math.min(100, Math.round((sumVramUsed / sumVramTot) * 100))) : null;
    const vramTotalGib =
      sumVramTot > 0 ? (sumVramTot / 1024).toFixed(sumVramTot >= 16384 ? 0 : 1) : null;

    const cleanGpuName = localizeDynamicText(g0.name);
    const titlePrefix = apple
      ? cleanGpuName
      : gpuCount > 1
        ? `${gpuCount}× ${cleanGpuName}`
        : `GPU #${g0.index} · ${cleanGpuName}`;

    if (isDormant) {
      const powerLimSum = gpus.reduce(
        (a, g) => a + (typeof g.powerLimitW === "number" && g.powerLimitW > 0 ? g.powerLimitW : 0),
        0,
      );
      const specBits = [
        vramTotalGib ? `${vramTotalGib} GiB` : null,
        powerLimSum > 0 ? `${powerLimSum.toFixed(0)}W Cap` : null,
      ].filter(Boolean);
      const rightPill = `<span class="fleet-hw-pill mono">${esc(
        specBits.join(" · ") || (isSleeping ? tr("低功耗待命", "Low-Power Standby") : tr("待恢复采集", "Offline")),
      )}</span>`;
      const stateVal = isSleeping ? tr("休眠待命 0%", "Standby 0%") : "--";
      const capLabel = apple ? tr("统一内存池", "Unified Pool") : tr("显存容量", "VRAM Cap");
      const capVal = vramTotalGib ? `${vramTotalGib} GiB` : "--";

      return `
        <div class="fleet-slot-accel">
          <div class="fleet-gpu-item is-dormant">
            <div class="fleet-gpu-head">
              <span class="fleet-gpu-name mono" title="${esc(titlePrefix)}">${esc(titlePrefix)}</span>
              <div class="fleet-gpu-pills">${rightPill}</div>
            </div>
            <div class="fleet-gpu-meters">
              <div class="collector-meter-item">
                <div class="collector-meter-label">
                  <span>${esc(apple ? tr("GPU 状态", "GPU State") : tr("核心状态", "Core State"))}</span>
                  <span class="mono">${esc(stateVal)}</span>
                </div>
                <div class="budget-meter is-muted"><div class="budget-meter-fill" style="width:0%"></div></div>
              </div>
              <div class="collector-meter-item">
                <div class="collector-meter-label">
                  <span>${esc(capLabel)}</span>
                  <span class="mono">${esc(capVal)}</span>
                </div>
                <div class="budget-meter is-muted"><div class="budget-meter-fill" style="width:0%"></div></div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (apple) {
      const pressurePill = renderMemoryPressurePill(g0.memoryPressure || host.memoryPressure);
      const utilNum = avgUtil ?? 0;
      const activeMemVal = hasUsedVram
        ? `${(sumVramUsed / 1024).toFixed(1)} / ${(sumVramTot / 1024).toFixed(0)} GiB (${vramPct ?? 0}%)`
        : vramTotalGib
          ? tr(`${vramTotalGib} GiB 共享`, `${vramTotalGib} GiB Shared`)
          : tr("在线就绪", "Ready");
      const memBarPct = vramPct ?? utilNum;

      return `
        <div class="fleet-slot-accel">
          <div class="fleet-gpu-item is-apple">
            <div class="fleet-gpu-head">
              <span class="fleet-gpu-name mono" title="${esc(titlePrefix)}">${esc(titlePrefix)}</span>
              <div class="fleet-gpu-pills">${pressurePill}</div>
            </div>
            <div class="fleet-gpu-meters">
              <div class="collector-meter-item">
                <div class="collector-meter-label">
                  <span>${esc(tr("GPU 利用率", "GPU Util"))}</span>
                  <span class="mono">${esc(avgUtil !== null ? `${utilNum.toFixed(0)}%` : "0%")}</span>
                </div>
                <div class="budget-meter"><div class="budget-meter-fill ${utilNum >= 88 ? "warn" : ""}" style="width:${utilNum}%"></div></div>
              </div>
              <div class="collector-meter-item">
                <div class="collector-meter-label">
                  <span>${esc(tr("统一显存活跃", "Unified Active"))}</span>
                  <span class="mono" title="${esc(activeMemVal)}">${esc(activeMemVal)}</span>
                </div>
                <div class="budget-meter"><div class="budget-meter-fill ${memBarPct >= 88 ? "warn" : ""}" style="width:${memBarPct}%"></div></div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const maxTemp = gpus.reduce<number | null>(
      (acc, g) => (typeof g.tempC === "number" ? Math.max(acc ?? -999, g.tempC) : acc),
      null,
    );
    const sumPowerW = gpus.reduce<number | null>(
      (acc, g) => (typeof g.powerW === "number" ? (acc ?? 0) + g.powerW : acc),
      null,
    );
    const sumPowerLimW = gpus.reduce<number | null>(
      (acc, g) => (typeof g.powerLimitW === "number" && g.powerLimitW > 0 ? (acc ?? 0) + g.powerLimitW : acc),
      null,
    );
    const maxFan = gpus.reduce<number | null>(
      (acc, g) => (typeof g.fanPct === "number" ? Math.max(acc ?? -1, g.fanPct) : acc),
      null,
    );

    const tempBadge =
      maxTemp !== null
        ? `<span class="fleet-hw-pill mono ${maxTemp >= 82 ? "is-bad" : maxTemp >= 74 ? "is-warn" : ""}">${esc(`${maxTemp.toFixed(0)}°C`)}</span>`
        : "";
    const powerBadge =
      sumPowerW !== null
        ? `<span class="fleet-hw-pill mono">${esc(
            sumPowerLimW !== null && sumPowerLimW > 0
              ? `${sumPowerW.toFixed(0)} / ${sumPowerLimW.toFixed(0)}W`
              : `${sumPowerW.toFixed(0)}W`,
          )}</span>`
        : sumPowerLimW !== null && sumPowerLimW > 0
          ? `<span class="fleet-hw-pill mono">${esc(`${sumPowerLimW.toFixed(0)}W Cap`)}</span>`
          : "";
    const fanBadge =
      maxFan !== null
        ? `<span class="fleet-hw-pill mono">${esc(
            maxFan === 0 && (maxTemp === null || maxTemp < 55)
              ? tr("风扇 0%", "Fan 0%")
              : tr(`风扇 ${maxFan.toFixed(0)}%`, `Fan ${maxFan.toFixed(0)}%`),
          )}</span>`
        : "";

    const utilNum = avgUtil ?? 0;
    const vramText = hasUsedVram
      ? `${(sumVramUsed / 1024).toFixed(1)} / ${(sumVramTot / 1024).toFixed(0)} GiB (${vramPct}%)`
      : vramTotalGib
        ? `${vramTotalGib} GiB`
        : "--";

    return `
      <div class="fleet-slot-accel">
        <div class="fleet-gpu-item is-discrete">
          <div class="fleet-gpu-head">
            <span class="fleet-gpu-name mono" title="${esc(titlePrefix)}">${esc(titlePrefix)}</span>
            <div class="fleet-gpu-pills">
              ${tempBadge}
              ${powerBadge}
              ${fanBadge}
            </div>
          </div>
          <div class="fleet-gpu-meters">
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("核心利用率", "Core Util"))}</span>
                <span class="mono">${esc(avgUtil !== null ? `${utilNum.toFixed(0)}%` : "--")}</span>
              </div>
              <div class="budget-meter"><div class="budget-meter-fill ${utilNum >= 85 ? "warn" : ""}" style="width:${utilNum}%"></div></div>
            </div>
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("显存占用", "VRAM"))}</span>
                <span class="mono" title="${esc(vramText)}">${esc(vramText)}</span>
              </div>
              <div class="budget-meter"><div class="budget-meter-fill ${(vramPct ?? 0) >= 88 ? "warn" : ""}" style="width:${vramPct ?? 0}%"></div></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // CPU / Storage / Hypervisor Hosts without GPU: render uniform Engine / Guest Architecture slot
  const guests = Array.isArray(host.guests) ? host.guests : [];
  const hasGuests = guests.length > 0;
  const runningGuests = guests.filter((g) => g.status === "running").length;
  const cores = typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0 ? host.cpuCoresTotal : null;
  const isStorage = isStorageOrHypervisorHost(host) && !hasGuests;

  const engineName = hasGuests
    ? `${canonModel || "Proxmox VE"} · ${tr("虚拟化宿主", "Hypervisor")}`
    : isStorage
      ? `${canonModel || "NAS"} · ${tr("存储阵列引擎", "Storage Engine")}`
      : `${canonModel || tr("通用多核计算", "Multi-Core CPU")}`;

  const enginePill = isDormant
    ? `<span class="fleet-hw-pill mono">${esc(isSleeping ? tr("休眠零负载", "Standby 0W") : tr("离线", "Offline"))}</span>`
    : hasGuests
      ? `<span class="fleet-hw-pill mono">${esc(tr(`${runningGuests}/${guests.length} 实例运行`, `${runningGuests}/${guests.length} Guests Up`))}</span>`
      : renderMemoryPressurePill(host.memoryPressure) ||
        `<span class="fleet-hw-pill mono">${esc(cores ? tr(`${cores} 核在线`, `${cores}c Online`) : tr("在线就绪", "Online"))}</span>`;

  if (isDormant) {
    return `
      <div class="fleet-slot-accel">
        <div class="fleet-gpu-item is-dormant">
          <div class="fleet-gpu-head">
            <span class="fleet-gpu-name mono" title="${esc(engineName)}">${esc(engineName)}</span>
            <div class="fleet-gpu-pills">${enginePill}</div>
          </div>
          <div class="fleet-gpu-meters">
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("引擎状态", "Engine State"))}</span>
                <span class="mono">${esc(isSleeping ? tr("休眠待命 0%", "Standby 0%") : "--")}</span>
              </div>
              <div class="budget-meter is-muted"><div class="budget-meter-fill" style="width:0%"></div></div>
            </div>
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("核心配额", "CPU Quota"))}</span>
                <span class="mono">${esc(cores ? tr(`${cores} 核`, `${cores} Cores`) : "--")}</span>
              </div>
              <div class="budget-meter is-muted"><div class="budget-meter-fill" style="width:0%"></div></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (hasGuests) {
    const guestPct = Math.round((runningGuests / Math.max(1, guests.length)) * 100);
    const load5Pct = cores ? Math.max(0, Math.min(100, Math.round((host.load5 / cores) * 100))) : 0;
    return `
      <div class="fleet-slot-accel">
        <div class="fleet-gpu-item is-cpu-engine">
          <div class="fleet-gpu-head">
            <span class="fleet-gpu-name mono" title="${esc(engineName)}">${esc(engineName)}</span>
            <div class="fleet-gpu-pills">${enginePill}</div>
          </div>
          <div class="fleet-gpu-meters">
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("VM / LXC 在线", "VM / LXC Up"))}</span>
                <span class="mono">${esc(`${runningGuests} / ${guests.length}`)}</span>
              </div>
              <div class="budget-meter"><div class="budget-meter-fill ${runningGuests < guests.length ? "warn" : ""}" style="width:${guestPct}%"></div></div>
            </div>
            <div class="collector-meter-item">
              <div class="collector-meter-label">
                <span>${esc(tr("5m / 15m 均载", "Load 5m/15m"))}</span>
                <span class="mono">${esc(`${host.load5.toFixed(2)} / ${host.load15.toFixed(2)}`)}</span>
              </div>
              <div class="budget-meter"><div class="budget-meter-fill ${load5Pct >= 88 ? "warn" : ""}" style="width:${load5Pct}%"></div></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const load1Pct = cores ? Math.max(0, Math.min(100, Math.round((host.load1 / cores) * 100))) : 0;
  const load15Pct = cores ? Math.max(0, Math.min(100, Math.round((host.load15 / cores) * 100))) : 0;
  return `
    <div class="fleet-slot-accel">
      <div class="fleet-gpu-item is-cpu-engine">
        <div class="fleet-gpu-head">
          <span class="fleet-gpu-name mono" title="${esc(engineName)}">${esc(engineName)}</span>
          <div class="fleet-gpu-pills">${enginePill}</div>
        </div>
        <div class="fleet-gpu-meters">
          <div class="collector-meter-item">
            <div class="collector-meter-label">
              <span>${esc(tr("1m / 5m 负载", "Load 1m/5m"))}</span>
              <span class="mono">${esc(`${host.load1.toFixed(2)} / ${host.load5.toFixed(2)}`)}</span>
            </div>
            <div class="budget-meter"><div class="budget-meter-fill ${load1Pct >= 88 ? "warn" : ""}" style="width:${load1Pct}%"></div></div>
          </div>
          <div class="collector-meter-item">
            <div class="collector-meter-label">
              <span>${esc(tr("15m 均载", "Load 15m"))}</span>
              <span class="mono">${esc(`${host.load15.toFixed(2)}${cores ? ` / ${cores}c` : ""}`)}</span>
            </div>
            <div class="budget-meter"><div class="budget-meter-fill ${load15Pct >= 88 ? "warn" : ""}" style="width:${load15Pct}%"></div></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderSingleFleetHostCard(
  host: HomeInfraPveHostVitals,
  resolved: ResolvedTenantTopology,
  refIso: string,
): string {
  const pState = resolveHostEffectivePowerState(host);
  const canon = resolveCanonicalHostDisplay(host, resolved);
  const roleText =
    localizeDynamicText(pickLocale(host.roleLabel, host.roleLabelEn)) ||
    tr("基础设施与算力节点", "Infrastructure & Compute Node");

  const cardClasses = [
    "fleet-host-card",
    pState === "sleeping" ? "is-sleeping" : "",
    pState === "offline" ? "is-offline" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const dotClass =
    pState === "sleeping"
      ? "status-sleeping"
      : pState === "offline"
        ? "status-outage"
        : `status-${host.state}`;

  const powerBadgeHtml =
    pState === "sleeping"
      ? `<span class="badge badge-sleeping">${esc(
          host.wakeCapable
            ? tr("S4 休眠 · 免告警", "S4 Sleeping · No Alert")
            : tr("待机休眠 · 免告警", "Standby · No Alert"),
        )}</span>`
      : pState === "offline"
        ? `<span class="badge badge-bad">${esc(tr("异常失联", "Offline"))}</span>`
        : `<span class="badge ${badgeClassForState(host.state)}">${esc(infraStateLabel(host.state))}</span>`;

  const remoteLabelText = pickLocale(host.remoteLabel, host.remoteLabelEn) || tr("远控桌面", "Remote Desk");
  const remoteBtnHtml =
    host.remoteUrl && host.ip !== MASKED_IP_CN
      ? `<a class="btn-remote-desk" href="${esc(host.remoteUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(
          pState === "sleeping"
            ? tr("打开远控控制台（支持先发送 WOL 魔术包唤醒主机）", "Open remote desktop console (wake host via WOL first)")
            : tr("直达远程桌面控制台", "Open remote desktop console"),
        )}"><span>${esc(remoteLabelText)}</span><span aria-hidden="true">↗</span></a>`
      : "";

  const showSshCopy = Boolean(host.sshCommand && host.ip !== MASKED_IP_CN && pState === "online");
  const sshBtnHtml = showSshCopy
    ? `<button type="button" class="btn-copy-ssh mono" data-copy-text="${esc(host.sshCommand!)}" title="${esc(tr("一键复制 SSH 命令", "Copy SSH command"))}">${esc(host.sshCommand!)}</button>`
    : "";

  const metaSegments = [
    canon.model || null,
    host.osLabel ? localizeDynamicText(host.osLabel) : null,
    host.ip && host.ip !== "--" ? localizeDynamicText(host.ip) : null,
  ].filter(Boolean);
  const metaLineText = metaSegments.join(" · ") || localizeDynamicText(host.hostName || host.id);

  const effCpuPct =
    typeof host.cpuUtilPct1m === "number"
      ? host.cpuUtilPct1m
      : typeof host.cpuPct === "number"
        ? host.cpuPct
        : host.cpuCoresTotal && host.cpuCoresTotal > 0 && host.load1 > 0
          ? Math.min(100, (host.load1 / host.cpuCoresTotal) * 100)
          : null;
  const cpuPctClamped = effCpuPct !== null ? Math.max(0, Math.min(100, effCpuPct)) : 0;

  const hasMem = host.memTotalMib > 0;
  const memUsedMib = hasMem ? Math.max(0, host.memTotalMib - host.memAvailMib) : 0;
  const memPct = hasMem ? Math.max(0, Math.min(100, Math.round((memUsedMib / host.memTotalMib) * 100))) : 0;
  const memTotalGib = hasMem ? host.memTotalMib / 1024 : 0;
  const memUsedGib = hasMem ? memUsedMib / 1024 : 0;

  const rootVol = (host.storageVolumes ?? [])[0];
  const diskTotalGib =
    typeof host.diskTotalGib === "number" && host.diskTotalGib > 0
      ? host.diskTotalGib
      : rootVol && rootVol.totalGib > 0
        ? rootVol.totalGib
        : null;
  const diskFreeGib =
    typeof host.diskFreeGib === "number" && host.diskFreeGib >= 0
      ? host.diskFreeGib
      : rootVol && rootVol.totalGib > 0
        ? Math.max(0, rootVol.totalGib - rootVol.usedGib)
        : null;
  const diskPct = Math.max(0, Math.min(100, host.diskUsedPct || (rootVol?.usedPct ?? 0)));

  const accelSlotHtml = renderUniformAccelSlot(host, canon.model, pState);

  const isSleeping = pState === "sleeping";
  const isOffline = pState === "offline";

  const cpuLabelLeft = isSleeping ? tr("CPU 配额", "CPU Quota") : tr("CPU 利用率 / 负载", "CPU / Load");
  const cpuRight = isSleeping
    ? typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0
      ? tr(`${host.cpuCoresTotal} 核 · 休眠冻结`, `${host.cpuCoresTotal}c · Frozen`)
      : tr("休眠冻结", "Frozen")
    : isOffline
      ? "--"
      : [
          effCpuPct !== null ? `${cpuPctClamped.toFixed(1)}%` : null,
          typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0
            ? `Load ${host.load1.toFixed(2)} / ${host.cpuCoresTotal}c`
            : host.load1 > 0
              ? `Load ${host.load1.toFixed(2)}`
              : null,
          typeof host.tempC === "number" && !(host.gpus?.length) ? `${host.tempC.toFixed(0)}°C` : null,
        ]
          .filter(Boolean)
          .join(" · ") || "--";
  const cpuBarWidth = isSleeping || isOffline ? 0 : cpuPctClamped;

  const memLabelLeft = isSleeping ? tr("内存配额", "RAM Quota") : tr("内存占用", "Memory");
  const memRight = isSleeping
    ? memTotalGib > 0
      ? tr(`${memTotalGib.toFixed(0)} GiB · 状态保持`, `${memTotalGib.toFixed(0)} GiB · Retained`)
      : tr("休眠保持", "Retained")
    : isOffline
      ? "--"
      : hasMem
        ? `${memUsedGib.toFixed(memTotalGib >= 16 ? 1 : 2)} / ${memTotalGib.toFixed(0)} GiB (${memPct}%)`
        : "--";
  const memBarWidth = isSleeping || isOffline ? 0 : memPct;

  const diskRight =
    diskFreeGib !== null && diskTotalGib !== null
      ? tr(
          `余 ${fmtStorageGib(diskFreeGib)} / ${fmtStorageGib(diskTotalGib)} (${diskPct.toFixed(0)}%)`,
          `${fmtStorageGib(diskFreeGib)} free / ${fmtStorageGib(diskTotalGib)} (${diskPct.toFixed(0)}%)`,
        )
      : diskPct > 0
        ? tr(`已用 ${diskPct.toFixed(1)}%`, `${diskPct.toFixed(1)}% used`)
        : "--";

  const vitalsSlotHtml = `
    <div class="fleet-slot-vitals">
      <div class="collector-meter-item">
        <div class="collector-meter-label">
          <span>${esc(cpuLabelLeft)}</span>
          <span class="mono" title="${esc(cpuRight)}">${esc(cpuRight)}</span>
        </div>
        <div class="budget-meter ${isSleeping || isOffline ? "is-muted" : ""}"><div class="budget-meter-fill ${cpuBarWidth >= 88 ? "warn" : ""}" style="width:${cpuBarWidth}%"></div></div>
      </div>
      <div class="collector-meter-item">
        <div class="collector-meter-label">
          <span>${esc(memLabelLeft)}</span>
          <span class="mono" title="${esc(memRight)}">${esc(memRight)}</span>
        </div>
        <div class="budget-meter ${isSleeping || isOffline ? "is-muted" : ""}"><div class="budget-meter-fill ${memBarWidth >= 88 ? "warn" : ""}" style="width:${memBarWidth}%"></div></div>
      </div>
      <div class="collector-meter-item">
        <div class="collector-meter-label">
          <span>${esc(tr("磁盘可用余量", "Disk Free"))}</span>
          <span class="mono" title="${esc(diskRight)}">${esc(diskRight)}</span>
        </div>
        <div class="budget-meter ${isSleeping || isOffline ? "is-muted" : ""}"><div class="budget-meter-fill ${!isSleeping && diskPct >= 88 ? "warn" : ""}" style="width:${diskPct}%"></div></div>
      </div>
    </div>
  `;

  let footLeft = "";
  let footLeftTooltip = "";
  let footRight = "";

  if (isSleeping) {
    const sleepElapsed = fmtSleepingElapsed(host.sleepingSince, refIso);
    const sleepSinceFormatted = host.sleepingSince ? fmtLocalTime(host.sleepingSince) : "";
    const fullWakeHint =
      localizeDynamicText(pickLocale(host.wakeHint, host.wakeHintEn)) ||
      (host.wakeCapable
        ? tr(
            "空闲自动进入 S4 休眠省电防死机；发送局域网 WOL 魔术包约 35–45 秒即可恢复在线，不触发离线误告警。",
            "Entered S4 hibernation automatically on idle; send a LAN WOL magic packet (~35–45s recovery). Exempt from offline alerts.",
          )
        : tr(
            "按需便携节点当前合盖待机休眠中；唤醒联网后自动恢复实时遥测上报，不触发失联告警。",
            "On-demand portable node currently in standby sleep; live telemetry resumes automatically on wake without triggering alerts.",
          ));
    footLeft = host.wakeCapable
      ? tr("WOL 魔术包 (UDP 9) ~35–45s 唤醒 · 免告警", "WOL Magic Packet (UDP 9) ~35–45s wake")
      : tr("按需待机休眠 · 唤醒联网自动恢复", "On-demand standby · Auto-resumes on wake");
    footLeftTooltip = fullWakeHint;
    footRight = sleepElapsed
      ? tr(`已休眠 ${sleepElapsed}`, `Slept ${sleepElapsed}`)
      : sleepSinceFormatted
        ? tr(`休眠于 ${sleepSinceFormatted}`, `Since ${sleepSinceFormatted}`)
        : tr("正常休眠", "Sleeping");
  } else if (isOffline) {
    const serviceNoteText = localizeDynamicText(pickLocale(host.serviceSummary, host.serviceSummaryEn));
    footLeft =
      serviceNoteText ||
      tr("常驻节点探活超时 · 请检查电源或网络链路", "Always-on host probe timed out · Check power/LAN");
    footLeftTooltip = footLeft;
    footRight = tr("失联告警", "Fault");
  } else {
    const hasNet = typeof host.netRxMbps === "number" || typeof host.netTxMbps === "number";
    const netBits: string[] = [];
    if (host.netIface) netBits.push(host.netIface);
    if (hasNet) {
      netBits.push(`↓ ${fmtNetThroughput(host.netRxMbps)} / ↑ ${fmtNetThroughput(host.netTxMbps)}`);
    }
    if (typeof host.activeSessions === "number" && host.activeSessions > 0) {
      netBits.push(tr(`${host.activeSessions} 会话`, `${host.activeSessions} sess`));
    }
    if (typeof host.agentTps === "number" && host.agentTps > 0) {
      netBits.push(`${host.agentTps.toFixed(1)} tok/s`);
    }
    if (host.guests && host.guests.length > 0) {
      const guestSummary = host.guests
        .map((g) => `${g.vmid} ${localizeDynamicText(g.name)} (${guestStatusLabel(g.status)})`)
        .join(" · ");
      netBits.push(guestSummary);
    }
    footLeft = netBits.join(" · ") || tr("实时遥测在线", "Live Telemetry Online");
    footLeftTooltip = footLeft;

    const uptimeText = fmtCompactDurationSec(host.uptimeSec);
    const lastSeenText = host.lastSeenAt ? fmtLocalTime(host.lastSeenAt) : "";
    footRight = uptimeText
      ? tr(`运行 ${uptimeText}`, `Up ${uptimeText}`)
      : lastSeenText
        ? tr(`上报 ${lastSeenText}`, `Seen ${lastSeenText}`)
        : tr("在线", "Online");
  }

  const footSlotHtml = `
    <footer class="fleet-slot-foot ${isOffline ? "is-offline" : ""}">
      <span class="fleet-foot-left mono" title="${esc(footLeftTooltip)}">${esc(footLeft)}</span>
      <span class="fleet-foot-right mono">${esc(footRight)}</span>
    </footer>
  `;

  return `
    <article class="${cardClasses}" data-fleet-host-id="${esc(host.id)}">
      <header class="fleet-slot-head">
        <div class="fleet-head-top">
          <div class="fleet-title-wrap">
            <span class="status-dot ${esc(dotClass)}"></span>
            <strong class="fleet-host-title" title="${esc(canon.title)}">${esc(canon.title)}</strong>
          </div>
          <div class="fleet-card-actions">
            ${remoteBtnHtml}
            ${powerBadgeHtml}
          </div>
        </div>
        <div class="fleet-role-line" title="${esc(roleText)}">${esc(roleText)}</div>
        <div class="fleet-meta-line">
          <span class="fleet-meta-spec mono" title="${esc(metaLineText)}">${esc(metaLineText)}</span>
          ${sshBtnHtml}
        </div>
      </header>
      ${accelSlotHtml}
      ${vitalsSlotHtml}
      ${footSlotHtml}
    </article>
  `;
}

export interface FleetAggregatedStats {
  allHosts: HomeInfraPveHostVitals[];
  onlineCount: number;
  sleepingCount: number;
  offlineCount: number;
  gpuHostCount: number;
  onlineGpuHostCount: number;
  infraHostCount: number;
  onlineCores: number;
  totalCores: number;
  onlineRamUsedGib: number;
  onlineRamGib: number;
  totalRamGib: number;
  discreteGpuCount: number;
  onlineDiscreteGpuCount: number;
  appleGpuCount: number;
  totalGpuPowerW: number;
  totalDiskFreeGib: number;
  totalDiskTotalGib: number;
  totalRxMbps: number;
  totalTxMbps: number;
  overallFleetState: HealthState;
}

export function computeFleetAggregatedStats(snap: HomeInfraStoredSnapshot): FleetAggregatedStats {
  const allHosts = sortFleetHosts(resolveSnapshotHosts(snap));
  let onlineCount = 0;
  let sleepingCount = 0;
  let offlineCount = 0;
  let gpuHostCount = 0;
  let onlineGpuHostCount = 0;
  let infraHostCount = 0;
  let onlineCores = 0;
  let totalCores = 0;
  let onlineRamUsedGib = 0;
  let onlineRamGib = 0;
  let totalRamGib = 0;
  let discreteGpuCount = 0;
  let onlineDiscreteGpuCount = 0;
  let appleGpuCount = 0;
  let totalGpuPowerW = 0;
  let totalDiskFreeGib = 0;
  let totalDiskTotalGib = 0;
  let totalRxMbps = 0;
  let totalTxMbps = 0;

  for (const h of allHosts) {
    const pState = resolveHostEffectivePowerState(h);
    if (pState === "online") onlineCount += 1;
    else if (pState === "sleeping") sleepingCount += 1;
    else offlineCount += 1;

    if (isGpuOrPersonalComputeHost(h)) {
      gpuHostCount += 1;
      if (pState === "online") onlineGpuHostCount += 1;
    }
    if (isStorageOrHypervisorHost(h)) {
      infraHostCount += 1;
    }

    const cores = typeof h.cpuCoresTotal === "number" && h.cpuCoresTotal > 0 ? h.cpuCoresTotal : 0;
    const ram = h.memTotalMib > 0 ? h.memTotalMib / 1024 : 0;
    const ramUsed = h.memTotalMib > 0 ? Math.max(0, h.memTotalMib - h.memAvailMib) / 1024 : 0;
    totalCores += cores;
    totalRamGib += ram;

    const rootVol = (h.storageVolumes ?? [])[0];
    const dTot =
      typeof h.diskTotalGib === "number" && h.diskTotalGib > 0
        ? h.diskTotalGib
        : rootVol && rootVol.totalGib > 0
          ? rootVol.totalGib
          : 0;
    const dFree =
      typeof h.diskFreeGib === "number" && h.diskFreeGib >= 0
        ? h.diskFreeGib
        : rootVol && rootVol.totalGib > 0
          ? Math.max(0, rootVol.totalGib - rootVol.usedGib)
          : 0;
    totalDiskTotalGib += dTot;
    totalDiskFreeGib += dFree;

    if (pState === "online") {
      onlineCores += cores;
      onlineRamGib += ram;
      onlineRamUsedGib += ramUsed;
      if (typeof h.netRxMbps === "number" && h.netRxMbps > 0) totalRxMbps += h.netRxMbps;
      if (typeof h.netTxMbps === "number" && h.netTxMbps > 0) totalTxMbps += h.netTxMbps;
    }

    for (const g of h.gpus ?? []) {
      if (isAppleGpu(g)) {
        appleGpuCount += 1;
      } else {
        discreteGpuCount += 1;
        if (pState === "online") {
          onlineDiscreteGpuCount += 1;
          if (typeof g.powerW === "number" && g.powerW > 0) {
            totalGpuPowerW += g.powerW;
          }
        }
      }
    }
  }

  const overallFleetState: HealthState =
    allHosts.length === 0
      ? "unknown"
      : offlineCount > 0
        ? "outage"
        : "operational";

  return {
    allHosts,
    onlineCount,
    sleepingCount,
    offlineCount,
    gpuHostCount,
    onlineGpuHostCount,
    infraHostCount,
    onlineCores,
    totalCores,
    onlineRamUsedGib,
    onlineRamGib,
    totalRamGib,
    discreteGpuCount,
    onlineDiscreteGpuCount,
    appleGpuCount,
    totalGpuPowerW,
    totalDiskFreeGib,
    totalDiskTotalGib,
    totalRxMbps,
    totalTxMbps,
    overallFleetState,
  };
}

export function renderFleetHostMonitorSection(
  snap: HomeInfraStoredSnapshot,
  opts: {
    filter?: FleetHostFilter;
    generatedAt?: string;
    standalonePage?: boolean;
  } = {},
): string {
  const stats = computeFleetAggregatedStats(snap);
  const { allHosts } = stats;
  if (allHosts.length === 0) return "";

  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const activeFilter: FleetHostFilter = opts.filter ?? "all";
  const refIso = opts.generatedAt || snap.receivedAt || snap.collectedAt;

  const filteredHosts = allHosts.filter((h) => {
    const pState = resolveHostEffectivePowerState(h);
    if (activeFilter === "online") return pState === "online";
    if (activeFilter === "sleeping") return pState === "sleeping";
    if (activeFilter === "gpu") return isGpuOrPersonalComputeHost(h);
    if (activeFilter === "infra") return isStorageOrHypervisorHost(h);
    return true;
  });

  const filterButtons: Array<{ id: FleetHostFilter; label: string }> = [
    { id: "all", label: tr(`全部 (${allHosts.length})`, `All (${allHosts.length})`) },
    ...(stats.gpuHostCount > 0
      ? [{ id: "gpu" as const, label: tr(`主力与算力站 (${stats.gpuHostCount})`, `Workstations (${stats.gpuHostCount})`) }]
      : []),
    ...(stats.infraHostCount > 0
      ? [{ id: "infra" as const, label: tr(`存储与虚拟化 (${stats.infraHostCount})`, `NAS & Hypervisors (${stats.infraHostCount})`) }]
      : []),
    { id: "online", label: tr(`在线 (${stats.onlineCount})`, `Online (${stats.onlineCount})`) },
    ...(stats.sleepingCount > 0
      ? [{ id: "sleeping" as const, label: tr(`S4 / 待机 (${stats.sleepingCount})`, `Sleeping (${stats.sleepingCount})`) }]
      : []),
  ];

  const summaryPills = [
    `<span class="badge badge-ok">${esc(tr(`在线 ${stats.onlineCount} 台`, `${stats.onlineCount} Online`))}</span>`,
    stats.sleepingCount > 0
      ? `<span class="badge badge-sleeping">${esc(tr(`正常休眠 ${stats.sleepingCount} 台（免告警）`, `${stats.sleepingCount} Sleeping (No Alert)`))}</span>`
      : "",
    stats.offlineCount > 0
      ? `<span class="badge badge-bad">${esc(tr(`异常失联 ${stats.offlineCount} 台`, `${stats.offlineCount} Offline`))}</span>`
      : "",
    stats.totalCores > 0
      ? `<span class="badge badge-neutral mono">${esc(tr(`活跃 ${stats.onlineCores}/${stats.totalCores} 核 · ${stats.onlineRamGib.toFixed(0)}/${stats.totalRamGib.toFixed(0)} GiB`, `${stats.onlineCores}/${stats.totalCores}c · ${stats.onlineRamGib.toFixed(0)}/${stats.totalRamGib.toFixed(0)} GiB`))}</span>`
      : "",
    stats.discreteGpuCount > 0
      ? `<span class="badge badge-neutral mono">${esc(tr(`独显 ${stats.onlineDiscreteGpuCount}/${stats.discreteGpuCount} 在线`, `${stats.onlineDiscreteGpuCount}/${stats.discreteGpuCount} dGPUs Up`))}</span>`
      : "",
  ].filter(Boolean);

  const cardsHtml =
    filteredHosts.length > 0
      ? filteredHosts.map((h) => renderSingleFleetHostCard(h, resolved, refIso)).join("")
      : `<p class="home-empty-hint">${esc(tr("当前筛选条件下暂无匹配主机。", "No hosts match the selected filter."))}</p>`;

  const sectionHeading = opts.standalonePage
    ? tr("主机实时负载矩阵", "Host Real-Time Telemetry Matrix")
    : tr("全舰队主机实时监控", "Fleet Real-Time Host Monitor");

  return `
    <section class="section-card fleet-monitor-section" aria-label="${esc(tr("全舰队主机实时监控", "Fleet Real-Time Host Monitor"))}">
      <div class="inv-header fleet-monitor-head">
        <div>
          <div class="fleet-monitor-title-row">
            <h2>${esc(sectionHeading)}</h2>
            <div class="fleet-summary-pills">${summaryPills.join("")}</div>
          </div>
          <p class="region-subtitle">${esc(
            tr(
              "按主力主控 → CUDA 工作站 → Mac 阵列 → 存储与虚拟化底座固定空间排布（休眠/唤醒不跳位），卡片四层指标跨列严格水平对齐",
              "Fixed spatial layout (Controller → CUDA Workstations → Mac Array → NAS & Hypervisors; zero jump on sleep/wake) with strict 4-row subgrid horizontal alignment",
            ),
          )}</p>
        </div>
        <div class="inv-filters" role="group" aria-label="${esc(tr("舰队主机筛选", "Fleet host filters"))}">
          ${filterButtons
            .map(
              (f) =>
                `<button type="button" class="btn btn-sm ${activeFilter === f.id ? "btn-toggle-active" : ""}" data-fleet-filter="${f.id}">${esc(f.label)}</button>`,
            )
            .join("")}
        </div>
      </div>
      <div class="fleet-monitor-grid">${cardsHtml}</div>
    </section>
  `;
}
