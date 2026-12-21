import { INSTANCE_CONFIG } from "../../config/instance.config.ts";
import {
  bindTopologyCanvasInteractions,
  combineWorstState,
  layoutTreeGraph,
  renderBlueprintFrameHeader,
  renderBlueprintInspector,
  renderTopologySvg,
  resetTopologyCanvasPan,
  type TopoColumn,
  type TopoGraph,
  type TopoInspectorChild,
  type TopoMetric,
  type TopoZoom,
  type TreeNodeSpec,
} from "../shared/blueprint-topology.ts";
import { esc, fmtBytes, fmtGib, fmtLocalTime, fmtMbps, stateLabel } from "../shared/format.ts";
import { pickLocale, tr } from "../shared/i18n.ts";
import type { HealthState, HostNetworkMetrics, ServiceView, StatusResponse } from "../shared/types.ts";

export interface CloudTopologyState {
  selectedNodeId: string | null;
  zoom: TopoZoom;
  collapsed: boolean;
  inspectorOpen?: boolean;
  fullscreen?: boolean;
}

function getColumns(isAdmin: boolean): TopoColumn[] {
  return isAdmin
    ? [
        { col: 0, code: "01", label: tr("01 · 边缘接入与容灾", "01 · Edge & Failover") },
        { col: 1, code: "02", label: tr("02 · 业务区域与主机", "02 · Regions & Hosts"), focal: true },
        { col: 2, code: "03", label: tr("03 · 运行服务 · 冷备 · 执行池", "03 · Services · Backups · Runners") },
      ]
    : [
        { col: 0, code: "01", label: tr("01 · 公开访问入口", "01 · Public Entry") },
        { col: 1, code: "02", label: tr("02 · 服务区域", "02 · Service Domains"), focal: true },
        { col: 2, code: "03", label: tr("03 · 实时监测端点", "03 · Monitored Endpoints") },
      ];
}

function serviceBadge(svc: ServiceView | undefined): string | undefined {
  if (!svc) return undefined;
  if (svc.latencyMs > 0 && svc.state !== "outage") return `${svc.latencyMs}ms`;
  return stateLabel(svc.state, svc.optional, svc.kind);
}

function serviceSummaryChild(svc: ServiceView): TopoInspectorChild {
  const lat = svc.latencyMs > 0 ? `${svc.latencyMs}ms` : "";
  const up = svc.uptimePct !== null ? `${svc.uptimePct.toFixed(1)}%` : "";
  const sub = [svc.endpoint, lat].filter(Boolean).join(" · ");
  const badge = up && svc.state === "operational" ? up : stateLabel(svc.state, svc.optional, svc.kind);
  return {
    name: pickLocale(svc.name, svc.nameEn),
    sub,
    state: svc.state,
    badgeText: badge,
  };
}

function serviceMetrics(svc: ServiceView, isAdmin: boolean): TopoMetric[] {
  const out: TopoMetric[] = [
    { label: tr("当前状态", "State"), value: stateLabel(svc.state, svc.optional, svc.kind) },
  ];
  if (svc.latencyMs > 0) out.push({ label: tr("探测延迟", "Latency"), value: `${svc.latencyMs} ms` });
  if (svc.uptimePct !== null) out.push({ label: tr("窗口可用率", "Uptime"), value: `${svc.uptimePct.toFixed(2)}%` });
  if (isAdmin && Array.isArray(svc.detail?.dnsResolvedIps)) {
    const resolved = (svc.detail.dnsResolvedIps as string[]).join(", ");
    out.push({
      label: tr("DNS A 解析", "DNS A Records"),
      value: svc.detail.dnsDrift === true ? `${tr("偏移", "Drift")} (${resolved})` : `${resolved} ✓`,
    });
  }
  if (isAdmin && typeof svc.detail?.latestBytes === "number") {
    out.push({ label: tr("最近备份体积", "Latest Backup"), value: fmtBytes(Number(svc.detail.latestBytes)) });
  }
  if (svc.checkedAt) out.push({ label: tr("最近探测", "Last Checked"), value: fmtLocalTime(svc.checkedAt) });
  return out;
}

function appendHostNetworkMetrics(target: TopoMetric[], net: HostNetworkMetrics | undefined): void {
  if (!net) return;
  if (typeof net.rxMbps === "number" || typeof net.txMbps === "number") {
    target.push({
      label: `${tr("实时吞吐", "Throughput")} (${net.iface})`,
      value: `↓${fmtMbps(net.rxMbps)} / ↑${fmtMbps(net.txMbps)}`,
    });
  }
  const todayTotal = (net.todayRxGib ?? 0) + (net.todayTxGib ?? 0);
  const monthTotal = (net.monthRxGib ?? 0) + (net.monthTxGib ?? 0);
  if (todayTotal > 0 || typeof net.todayRxGib === "number") {
    target.push({
      label: tr("今日 / 本月流量", "Today / Month Traffic"),
      value: `${fmtGib(todayTotal)} / ${fmtGib(monthTotal)}`,
    });
  }
  if (typeof net.tcpRetransPct === "number") {
    target.push({ label: tr("TCP 重传率", "TCP Retrans"), value: `${net.tcpRetransPct.toFixed(2)}%` });
  }
  if (typeof net.maxSendQBytes === "number") {
    const sendQKiB = Math.round(net.maxSendQBytes / 1024);
    target.push({
      label: tr("内核 Send-Q 峰值", "Max Send-Q"),
      value: `${sendQKiB} KiB${net.congestedSockets ? ` (${net.congestedSockets})` : ""}`,
    });
  }
}

function hasHostNetworkAlert(alerts: Record<string, string> | undefined): boolean {
  return Object.keys(alerts ?? {}).some((k) => k.startsWith("net:"));
}

export function buildCloudTopologyGraph(data: StatusResponse): TopoGraph {
  const onlineCount = data.healthOverview?.activeOnline ?? data.services.filter((s) => s.ok).length;
  const totalCount = data.healthOverview?.activeTotal ?? data.services.length;
  const cols = getColumns(data.authenticated);

  const effectiveRegions =
    data.regions.length > 0
      ? data.regions
      : [...new Set(data.services.map((s) => s.region))].map((rid, idx) => ({
          id: rid,
          priority: idx + 1,
          name: rid.toUpperCase(),
          nameEn: rid.toUpperCase(),
          tierLabel: "CORE",
          tierLabelEn: "CORE",
          subtitle: "",
          subtitleEn: "",
        }));

  const regionTrees: TreeNodeSpec[] = effectiveRegions
    .map((reg, idx): TreeNodeSpec | null => {
      const regSvcs = data.services.filter((s) => s.region === reg.id);
      const regHosts = data.authenticated
        ? Object.values(data.hosts ?? {}).filter((h) => h.region === reg.id)
        : [];
      if (regSvcs.length === 0 && regHosts.length === 0) return null;

      const okCount = regSvcs.filter((s) => s.ok).length;
      const primaryHost = regHosts[0];
      const hostNetDegraded = hasHostNetworkAlert(primaryHost?.alerts);

      const children: TreeNodeSpec[] = regSvcs.map((svc) => ({
        id: `topo-svc-${svc.id}`,
        col: 2,
        edgeLabel: svc.tier.toUpperCase(),
        edgeStyle: svc.visibility === "private" ? "dashed" : "solid",
        node: {
          id: `topo-svc-${svc.id}`,
          label: pickLocale(svc.name, svc.nameEn),
          sublabel: `${svc.endpoint ?? ""}${svc.uptimePct !== null ? ` · ${svc.uptimePct.toFixed(2)}%` : ""}`,
          kind: svc.kind.includes("backup")
            ? "backup"
            : svc.kind.includes("runner")
              ? "runner"
              : svc.id.includes("gateway")
                ? "gateway"
                : "service",
          state: svc.state,
          roleBadge: pickLocale(reg.tierLabel, reg.tierLabelEn),
          badgeText: serviceBadge(svc),
          summary: pickLocale(svc.description, svc.descriptionEn),
          metrics: serviceMetrics(svc, data.authenticated),
          jumpRegionId: reg.id,
        },
      }));

      const regMetrics: TopoMetric[] = [
        { label: tr("在线服务", "Online Services"), value: `${okCount}/${regSvcs.length}` },
      ];
      let regBadge = `${okCount}/${regSvcs.length}`;
      if (primaryHost) {
        if (typeof primaryHost.host?.memAvailableMib === "number") {
          regMetrics.push({
            label: tr("可用内存", "Avail Memory"),
            value: `${primaryHost.host.memAvailableMib.toFixed(0)} MiB`,
          });
        }
        if (typeof primaryHost.host?.diskFreeGib === "number") {
          regMetrics.push({
            label: tr("磁盘余量", "Disk Free"),
            value: `${primaryHost.host.diskFreeGib.toFixed(1)} GiB`,
          });
        }
        appendHostNetworkMetrics(regMetrics, primaryHost.network);
        if (primaryHost.network && typeof primaryHost.network.rxMbps === "number") {
          regBadge = fmtMbps((primaryHost.network.rxMbps ?? 0) + (primaryHost.network.txMbps ?? 0));
        }
      }

      return {
        id: `topo-reg-${reg.id}`,
        col: 1,
        edgeLabel: pickLocale(reg.tierLabel, reg.tierLabelEn),
        edgeStyle: "solid" as const,
        node: {
          id: `topo-reg-${reg.id}`,
          label: pickLocale(reg.name, reg.nameEn),
          sublabel: `${okCount}/${regSvcs.length} ${tr("在线", "Online")}`,
          kind: idx === 0 ? ("cluster" as const) : ("cloud" as const),
          state: combineWorstState([
            ...regSvcs.map((s) => s.state),
            ...(hostNetDegraded ? (["degraded"] as HealthState[]) : []),
          ]),
          focal: idx === 0,
          roleBadge: pickLocale(reg.tierLabel, reg.tierLabelEn),
          badgeText: regBadge,
          summary: pickLocale(reg.subtitle, reg.subtitleEn),
          metrics: regMetrics,
          inspectorChildren: regSvcs.map(serviceSummaryChild),
          jumpRegionId: reg.id,
        },
        children,
      } satisfies TreeNodeSpec;
    })
    .filter((x): x is TreeNodeSpec => x !== null);

  const rootTree: TreeNodeSpec = {
    id: "topo-root",
    col: 0,
    node: {
      id: "topo-root",
      label: `${INSTANCE_CONFIG.brand.parentName} ${INSTANCE_CONFIG.brand.productName}`,
      sublabel: `${onlineCount}/${totalCount} ${tr("在线", "Online")}`,
      kind: data.authenticated ? "edge" : "internet",
      state: data.overallState,
      roleBadge: data.authenticated
        ? tr("全局入口与容灾层", "Global Edge & Failover")
        : tr("公开可用性监测", "Public Availability"),
      badgeText: `${onlineCount}/${totalCount}`,
      summary: tr(
        "基于 config/instance.config.ts 自动生成的实时服务拓扑架构视图。",
        "Declarative real-time service topology generated from config/instance.config.ts.",
      ),
      metrics: [{ label: tr("在线服务", "Online Services"), value: `${onlineCount}/${totalCount}` }],
    },
    children: regionTrees,
  };

  return layoutTreeGraph(
    data.authenticated ? "custom-admin" : "custom-public",
    `${INSTANCE_CONFIG.brand.parentName} ${tr("服务运行架构", "Service Topology")}`,
    tr("声明式配置自动生成架构拓扑", "Auto-generated architecture blueprint from declarative config"),
    [rootTree],
    [],
    82,
    regionTrees[0]?.id ?? "topo-root",
    {
      frameTitle: `SYSTEM TOPOLOGY · ${INSTANCE_CONFIG.brand.parentName.toUpperCase()}`,
      caption: tr("实时探测与历史可用率架构状态", "Live probe latency, DNS integrity & availability blueprint"),
      columns: cols,
    },
  );
}

export function renderCloudTopologySection(data: StatusResponse, state: CloudTopologyState): string {
  const graph = buildCloudTopologyGraph(data);
  const validNodeIds = new Set(graph.nodes.map((n) => n.id));
  if (!state.selectedNodeId || !validNodeIds.has(state.selectedNodeId)) {
    state.selectedNodeId = graph.defaultSelectedId;
  }
  const inspectorOpen = state.inspectorOpen ?? false;
  const effectiveSelectedId = inspectorOpen ? state.selectedNodeId : null;
  const selectedNode = effectiveSelectedId ? graph.nodes.find((n) => n.id === effectiveSelectedId) : undefined;

  const collapseBtnHtml = `<div style="display:inline-flex;gap:6px;align-items:center">
    ${!state.collapsed ? `<button type="button" id="cloud-topo-fullscreen-btn" class="btn btn-sm ${state.fullscreen ? "btn-toggle-active" : ""}" aria-pressed="${state.fullscreen ? "true" : "false"}">${state.fullscreen ? tr("退出全屏", "Exit Fullscreen") : tr("全屏视图", "Fullscreen")}</button>` : ""}
    <button type="button" id="cloud-topo-collapse-btn" class="btn btn-sm" aria-expanded="${state.collapsed ? "false" : "true"}">${state.collapsed ? tr("展开架构图", "Expand Diagram") : tr("收起架构图", "Collapse Diagram")}</button>
  </div>`;
  const frameTitle = graph.frameTitle ?? `SYSTEM TOPOLOGY · ${graph.title}`;

  if (state.collapsed) {
    return `
      <section class="section-card topo-workspace blueprint-frame" aria-label="Service Topology">
        ${renderBlueprintFrameHeader(frameTitle, collapseBtnHtml)}
      </section>
    `;
  }

  return `
    <section class="section-card topo-workspace blueprint-frame ${!inspectorOpen ? "is-inspector-closed" : ""} ${state.fullscreen ? "is-fullscreen" : ""}" aria-label="Service Topology">
      ${renderBlueprintFrameHeader(frameTitle, collapseBtnHtml)}
      <div class="topo-toolbar cloud-topo-toolbar">
        <div class="topo-canvas-sub">${esc(graph.title)} · ${esc(graph.subtitle)}</div>
        <div class="topo-controls-right">
          <div class="topo-zoom-group" role="group" aria-label="Zoom">
            <button type="button" class="btn btn-sm ${state.zoom === "fit" ? "btn-toggle-active" : ""}" id="cloud-topo-zoom-fit">${tr("适配画布", "Fit")}</button>
            <button type="button" class="btn btn-sm" id="cloud-topo-zoom-out" aria-label="Zoom out">−</button>
            <button type="button" class="btn btn-sm tabular" id="cloud-topo-zoom-reset">${state.zoom === "fit" ? "1:1" : `${Math.round(state.zoom * 100)}%`}</button>
            <button type="button" class="btn btn-sm" id="cloud-topo-zoom-in" aria-label="Zoom in">+</button>
          </div>
          <button type="button" id="cloud-topo-inspector-btn" class="btn btn-sm ${inspectorOpen ? "btn-toggle-active" : ""}" aria-expanded="${inspectorOpen ? "true" : "false"}">${inspectorOpen ? tr("收起详情", "Hide Details") : tr("节点详情", "Inspect Node")}</button>
        </div>
      </div>

      <div class="topo-split">
        <div class="topo-canvas-pane">
          <div class="topo-canvas-scroll" id="cloud-topo-canvas-scroll" tabindex="0">
            ${renderTopologySvg(graph, effectiveSelectedId, state.zoom)}
          </div>
        </div>
        ${
          inspectorOpen
            ? renderBlueprintInspector(selectedNode, graph, {
                emptyHint: tr(
                  "点击左侧任意节点查看实时延迟、可用率或宿主机指标。",
                  "Select any node on the canvas to inspect latency, uptime, DNS, or host metrics.",
                ),
                showCloseBtn: true,
              })
            : ""
        }
      </div>

      <div class="blueprint-caption">
        <span>${esc(graph.caption ?? graph.subtitle)}</span>
        <span class="mono">${
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(pointer: coarse)").matches
            ? tr("点按节点查看详情 · 单指拖拽平移 · 顶部按钮缩放", "Tap node to inspect · Drag to pan · Toolbar zoom")
            : tr("点击节点查看详情 · 拖拽平移 · Ctrl/⌘+滚轮缩放", "Click node to inspect · Drag to pan · Ctrl/⌘+Wheel to zoom")
        }</span>
      </div>
    </section>
  `;
}

export function bindCloudTopologyEvents(
  root: HTMLElement,
  state: CloudTopologyState,
  onStateChange: () => void,
  prevScroll?: { left: number; top: number } | null,
): void {
  if (prevScroll) {
    const nextCanvas = document.getElementById("cloud-topo-canvas-scroll");
    if (nextCanvas) {
      nextCanvas.scrollLeft = prevScroll.left;
      nextCanvas.scrollTop = prevScroll.top;
    }
  }

  document.getElementById("cloud-topo-collapse-btn")?.addEventListener("click", () => {
    state.collapsed = !state.collapsed;
    if (state.collapsed) state.fullscreen = false;
    onStateChange();
  });

  document.getElementById("cloud-topo-fullscreen-btn")?.addEventListener("click", () => {
    state.fullscreen = !state.fullscreen;
    onStateChange();
  });

  document.getElementById("cloud-topo-inspector-btn")?.addEventListener("click", () => {
    const cur = state.inspectorOpen ?? false;
    state.inspectorOpen = !cur;
    onStateChange();
  });

  root
    .querySelector<HTMLButtonElement>('[aria-label="Service Topology"] [data-inspector-close]')
    ?.addEventListener("click", () => {
      state.inspectorOpen = false;
      onStateChange();
    });

  const adjustZoom = (delta: number) => {
    const base = state.zoom === "fit" ? 1 : state.zoom;
    state.zoom = Math.max(0.7, Math.min(1.6, Math.round((base + delta) * 100) / 100));
    onStateChange();
  };

  document.getElementById("cloud-topo-zoom-fit")?.addEventListener("click", () => {
    state.zoom = "fit";
    resetTopologyCanvasPan("cloud-topo-canvas");
    onStateChange();
  });
  document.getElementById("cloud-topo-zoom-out")?.addEventListener("click", () => adjustZoom(-0.15));
  document.getElementById("cloud-topo-zoom-reset")?.addEventListener("click", () => {
    state.zoom = 1;
    resetTopologyCanvasPan("cloud-topo-canvas");
    onStateChange();
  });
  document.getElementById("cloud-topo-zoom-in")?.addEventListener("click", () => adjustZoom(0.15));

  const focusNode = (nodeId: string) => {
    state.selectedNodeId = nodeId;
    state.inspectorOpen = true;
    onStateChange();
    const refocus = root.querySelector<Element>(`#cloud-topo-canvas-scroll [data-topo-node="${CSS.escape(nodeId)}"]`);
    if (refocus instanceof SVGElement || refocus instanceof HTMLElement) {
      refocus.focus({ preventScroll: true });
    }
  };

  const isOpen = state.inspectorOpen ?? false;
  bindTopologyCanvasInteractions(document.getElementById("cloud-topo-canvas-scroll"), {
    scopeKey: "cloud-topo-canvas",
    selectedNodeId: isOpen ? (state.selectedNodeId ?? null) : null,
    onSelectNode: (nodeId) => {
      if (nodeId !== state.selectedNodeId || !isOpen) {
        focusNode(nodeId);
      }
    },
    onClearSelection: () => {
      if (isOpen) {
        state.inspectorOpen = false;
        onStateChange();
      }
    },
    onWheelZoom: adjustZoom,
    onEscape: () => {
      if (state.fullscreen) {
        state.fullscreen = false;
        onStateChange();
      } else if (isOpen) {
        state.inspectorOpen = false;
        onStateChange();
      }
    },
  });

  root.querySelectorAll<HTMLButtonElement>("[data-jump-region]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const regionId = btn.dataset.jumpRegion;
      if (!regionId) return;
      const card = root.querySelector<HTMLElement>(`.region-card[data-region-id="${CSS.escape(regionId)}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "start" });
      card.classList.add("is-jump-highlight");
      window.setTimeout(() => card.classList.remove("is-jump-highlight"), 1400);
    });
  });
}
