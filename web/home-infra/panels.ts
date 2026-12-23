import type {
  HealthState,
  HomeInfraPveHostVitals,
  HomeInfraSiteDevice,
  HomeInfraStoredSnapshot,
  HomeInfraView,
  PrivateTopologyOverride,
} from "../../src/types.ts";
import { renderBlueprintInspector } from "../shared/blueprint-topology.ts";
import {
  badgeClassForState,
  deliveryStatusBadge,
  esc,
  fmtBytes,
  fmtLocalTime,
  guestStatusLabel,
  infraStateLabel,
} from "../shared/format.ts";
import { localizeDynamicText, pickLocale, tr } from "../shared/i18n.ts";
import {
  GENERIC_SVC_OWNERS,
  MASKED_IP_CN,
  classifyGpuCardState,
  extractGpuCardOwners,
  renderClusterCoordinationSection,
  renderClusterServicesStrip,
  resolveSnapshotHosts,
} from "./compute-coordination.ts";
import {
  computeFleetAggregatedStats,
  fmtNetThroughput,
  renderFleetHostMonitorSection,
  resolveHostEffectivePowerState,
  shouldRenderFleetHostMonitor,
} from "./fleet-monitor.ts";
import { deviceStatusToHealth, isGatewayDevice, nodeMetricsFromRecord, unifiStatusZh } from "./layout.ts";
import {
  ROOT_VOLUME_CN,
  fmtStorageGib,
  renderStoragePoolsSection,
  stripRedundantHostPrefix,
} from "./storage-pools.ts";
import {
  HOME_DEDUP_LOCAL_SHORTNAMES,
  HOME_SWITCH_SHORTNAMES,
  type ResolvedTenantTopology,
  resolveEffectiveTopology,
} from "./topology-config.ts";
import type {
  HomeInfraPageState,
  InventoryDomainFilter,
  InventoryEntityKind,
  InventoryRow,
  TopoGraph,
  TopoNode,
} from "./types.ts";
import { renderUserResourcesSection } from "./user-resources.ts";

export {
  computeFleetAggregatedStats,
  fmtNetThroughput,
  fmtStorageGib,
  renderClusterCoordinationSection,
  renderClusterServicesStrip,
  renderFleetHostMonitorSection,
  resolveHostEffectivePowerState,
  renderStoragePoolsSection,
  renderUserResourcesSection,
  shouldRenderFleetHostMonitor,
};

const DEMO_PREVIEW_MARKER = "\u793a\u4f8b\u9884\u89c8";

export function renderInspectorPanel(
  node: TopoNode | undefined,
  graph: TopoGraph,
  opts: { showCloseBtn?: boolean; drawerMode?: boolean } = {},
): string {
  return renderBlueprintInspector(node, graph, {
    emptyHint: tr(
      "点击拓扑图中任意网关、交换机、AP、存储或虚拟化节点查看实时参数与下联清单。",
      "Click any gateway, switch, AP, storage, or hypervisor node in the topology to inspect live metrics and downstream links.",
    ),
    showCloseBtn: opts.showCloseBtn,
    drawerMode: opts.drawerMode,
  });
}

export function visibilityModeLabelZh(mode: string): string {
  if (mode === "internal_members") return tr("全部内部成员只读可见", "Read-only for internal members");
  if (mode === "all_authenticated") return tr("全部登录用户只读可见", "Read-only for all signed-in users");
  return tr("仅指定成员名单可见", "Visible to listed members only");
}

export function renderTenantAccessPanel(hi: HomeInfraView, state: HomeInfraPageState): string {
  const shared = hi.sharedSpace;
  if (shared && !shared.canManage) {
    return "";
  }
  const space = hi.tenantSpace;
  const tokens = space?.tokens ?? [];
  const origin = typeof window !== "undefined" ? window.location.origin : "https://status.example.com";
  const probeDownloadHref = [origin, "agents", "private-probe.py"].join("/");
  const installerHref = [origin, "agents", "install-private-probe.sh"].join("/");
  const savedSiteName = hi.cloudTargets?.siteName ?? (shared ? shared.name : "");
  const savedTargetsLines = (hi.cloudTargets?.targets ?? []).map((t) => `${t.name} = ${t.url}`).join("\n");
  const safeSiteArg = (savedSiteName || (shared ? shared.name : tr("我的私人空间", "My Private Space"))).replace(/["`$\\]/g, "");
  const oneLineInstallCmd = state.newTokenPlaintext
    ? `curl -fsSL ${installerHref} | bash -s -- --url ${origin} --token ${state.newTokenPlaintext} --site "${safeSiteArg}"`
    : "";

  const newTokenBanner = state.newTokenPlaintext
    ? `
      <div class="notice-bar" style="margin-bottom:12px;border-color:var(--ok);background:color-mix(in srgb,var(--ok) 10%,var(--bg-card))">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
          <span style="font-weight:600">${esc(
            shared
              ? tr(
                  "已签发新的共享大屏上报令牌（明文仅展示一次，多台算力机可各自执行下方一键命令自动联邦汇聚）：",
                  "Issued new shared space ingest token (shown once in plaintext; run the command below across multiple compute nodes to federate):",
                )
              : tr(
                  "已签发新的私人空间上报令牌（明文仅展示一次，多台算力机可各自执行下方一键命令自动联邦汇聚）：",
                  "Issued new private space ingest token (shown once in plaintext; run the command below on any node to report telemetry):",
                ),
          )}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" id="copy-raw-token-btn" class="btn btn-sm" data-copy-text="${esc(state.newTokenPlaintext)}">${esc(tr("复制纯 Token", "Copy Raw Token"))}</button>
            <button type="button" id="copy-install-cmd-btn" class="btn btn-sm btn-primary" data-copy-text="${esc(oneLineInstallCmd)}">${esc(tr("一键复制安装命令", "Copy Install Command"))}</button>
          </div>
        </div>
        <code class="mono" style="display:block;padding:8px 10px;border-radius:8px;background:var(--bg-subtle);user-select:all;word-break:break-all">${esc(oneLineInstallCmd)}</code>
      </div>
    `
    : "";

  const tokenRows =
    tokens.length > 0
      ? tokens
          .map(
            (tk) => `
          <div class="mini-item" style="align-items:center;gap:10px">
            <div style="min-width:0;flex:1">
              <strong>${esc(tk.label)}</strong>
              <span class="badge badge-neutral mono" style="margin-left:6px">${esc(tk.prefix)}…</span>
              <div class="resource-id-sub mono">${esc(
                tr(
                  `权限域：${tk.scopes.join(", ")} · 创建于 ${fmtLocalTime(tk.createdAt)}${tk.lastUsedAt ? ` · 最近上报 ${fmtLocalTime(tk.lastUsedAt)}` : " · 尚未使用"}`,
                  `Scopes: ${tk.scopes.join(", ")} · Created ${fmtLocalTime(tk.createdAt)}${tk.lastUsedAt ? ` · Last push ${fmtLocalTime(tk.lastUsedAt)}` : " · Never used"}`,
                ),
              )}</div>
            </div>
            <button type="button" class="btn btn-sm" data-revoke-tenant-token="${esc(tk.id)}">${esc(tr("吊销", "Revoke"))}</button>
          </div>
        `,
          )
          .join("")
      : `<div class="mini-item"><span style="color:var(--text-muted)">${tr(
          "当前尚未签发上报令牌，点击下方按钮生成直属本空间的 <code>opls_</code> Bearer Token。",
          "No ingest tokens issued yet. Click Generate Token above to issue an <code>opls_</code> Bearer token.",
        )}</span></div>`;

  const isDemoPreview = Boolean(
    hi.snapshot?.sites?.[0]?.name?.includes(DEMO_PREVIEW_MARKER) ||
      hi.snapshot?.sites?.[0]?.name?.toLowerCase().includes("sample preview"),
  );
  const demoBtnHtml = !hi.snapshot
    ? `<button type="button" id="load-demo-snapshot-btn" class="btn btn-sm" title="${esc(tr("免配置在当前加密空间生成一份示例预览效果", "Generate a zero-config sample preview inside this encrypted space"))}">${esc(shared ? tr("一键预览算力集群示例", "Preview Compute Cluster Sample") : tr("一键预览示例拓扑", "Preview Sample Topology"))}</button>`
    : isDemoPreview && shared
      ? `<button type="button" id="clear-demo-snapshot-btn" class="btn btn-sm" title="${esc(tr("清空当前示例预览并恢复为空白待接入状态", "Clear sample preview and restore blank awaiting-ingest state"))}">${esc(tr("清除示例恢复空白", "Clear Sample Preview"))}</button>`
      : "";

  const sharedGovernanceHtml = shared
    ? `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px;margin-bottom:14px">
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;min-width:0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
            <strong style="font-size:13px;min-width:0">${esc(tr("空间可见范围与查看者脱敏策略", "Visibility Scope & Viewer Privacy Policy"))}</strong>
            <span class="badge badge-neutral mono">/spaces/${esc(shared.slug)}</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:8px">
            <input type="text" id="shared-space-name-input" value="${esc(shared.name)}" placeholder="${esc(tr("共享大屏名称（如：课题组计算资源）", "Shared dashboard name (e.g. Lab Compute Pool)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px;min-width:0;width:100%;max-width:100%" />
            <select id="shared-space-visibility-select" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px;min-width:0;width:100%;max-width:100%">
              <option value="internal_members" ${shared.visibilityMode === "internal_members" ? "selected" : ""}>${esc(tr("内部成员自动只读可见（推荐）", "Internal members read-only (Recommended)"))}</option>
              <option value="members_only" ${shared.visibilityMode === "members_only" ? "selected" : ""}>${esc(tr("仅右侧名单内成员可见", "Listed members only"))}</option>
              <option value="all_authenticated" ${shared.visibilityMode === "all_authenticated" ? "selected" : ""}>${esc(tr("全部登录用户只读可见", "All signed-in users read-only"))}</option>
            </select>
          </div>
          <input type="text" id="shared-space-desc-input" value="${esc(shared.description)}" placeholder="${esc(tr("大屏副标题说明（如：实验室 GPU 工作站、推理节点与共享数据集 NAS 实时负载）", "Subtitle (e.g. Lab GPU workstations, inference nodes, and shared NAS load)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px;min-width:0;max-width:100%" />
          <input type="text" id="shared-space-domains-input" value="${esc(shared.viewerDomains.join(", "))}" placeholder="${esc(tr("额外自动放行只读查看的邮箱后缀（可选，逗号分隔，如 lab.example.org）", "Additional allowed viewer email domains (optional, comma-separated)"))}" class="mono" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12px;min-width:0;max-width:100%" />
          <label class="check-field" style="font-size:12px;margin:2px 0">
            <input type="checkbox" id="shared-space-hide-ip-checkbox" ${shared.hideIpForViewers ? "checked" : ""} />
            ${esc(tr("对普通查看成员隐藏节点内网 IP（若需组内同学查看空闲机器内网 IP 连 SSH 可取消勾选）", "Mask LAN IPs for read-only viewers (uncheck so team members can see idle node IPs for SSH)"))}
          </label>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <button type="button" id="save-shared-space-settings-btn" class="btn btn-sm btn-primary">${esc(tr("保存范围与脱敏设置", "Save Visibility & Privacy"))}</button>
            ${shared.canDelete ? `<button type="button" id="delete-shared-space-btn" class="btn btn-sm" style="color:var(--bad)">${esc(tr("删除此共享大屏", "Delete Shared Space"))}</button>` : ""}
          </div>
        </div>
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;min-width:0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
            <strong style="font-size:13px;min-width:0">${esc(tr("空间管理员（Admin）与指定查看成员（Viewer）", "Space Admins & Explicit Viewers"))}</strong>
            <span class="badge badge-neutral">${esc(tr(`${(shared.members ?? []).length} 人在列`, `${(shared.members ?? []).length} listed`))}</span>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted)">${esc(tr("支持粘贴个人邮箱（逗号或空格分隔）补充不在企业域名内的课题组成员，或单独指定 1–2 位负责维护探针的协管员：", "Add external collaborators by email (comma- or space-separated) or grant co-admin access for probe maintenance:"))}</p>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <input type="text" id="shared-space-member-emails-input" placeholder="${esc(tr("输入邮箱（支持逗号分隔批量添加）", "Enter email(s), comma-separated"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);flex:1 1 160px;min-width:0;max-width:100%;font-size:12.5px" />
            <select id="shared-space-member-role-select" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px">
              <option value="viewer">${esc(tr("只读查看", "Viewer"))}</option>
              <option value="admin">${esc(tr("空间管理", "Admin"))}</option>
            </select>
            <button type="button" id="add-shared-space-member-btn" class="btn btn-sm btn-primary">${esc(tr("授权", "Grant"))}</button>
          </div>
          <div class="home-details-stack" style="max-height:155px;overflow-y:auto;margin-top:2px">
            ${
              (shared.members ?? []).length > 0
                ? (shared.members ?? [])
                    .map(
                      (m) => `
                  <div class="mini-item" style="align-items:center;gap:8px">
                    <div style="min-width:0;flex:1 1 160px">
                      <strong class="mono" style="font-size:12px">${esc(m.email)}</strong>
                      <span class="badge ${m.role === "admin" ? "badge-ok" : "badge-neutral"}" style="margin-left:6px">${esc(m.role === "admin" ? tr("空间管理", "Admin") : tr("只读查看", "Viewer"))}</span>
                    </div>
                    <button type="button" class="btn btn-sm" data-toggle-shared-member="${esc(m.email)}" data-next-role="${m.role === "admin" ? "viewer" : "admin"}">${esc(m.role === "admin" ? tr("改为只读", "Make Viewer") : tr("升为管理", "Make Admin"))}</button>
                    <button type="button" class="btn btn-sm" data-remove-shared-member="${esc(m.email)}">${esc(tr("移除", "Remove"))}</button>
                  </div>`,
                    )
                    .join("")
                : `<div class="mini-item"><span style="color:var(--text-muted)">${esc(tr("暂无显式名单成员", "No explicit member entries yet"))}</span></div>`
            }
          </div>
        </div>
      </div>
    `
    : "";

  const headingText = shared
    ? tr(`「${shared.name}」共享大屏管理与采集凭证中心`, `"${shared.name}" Shared Space Governance & Ingest Tokens`)
    : tr("我的私人空间快速接入向导与凭证中心", "Private Space Onboarding & Token Center");
  const subheadingHtml = shared
    ? tr(
        `采集凭证直属共享空间 <code>space:${esc(shared.slug)}</code>（与个人账号解耦，人员轮换不影响大屏运行）；只读查看成员无法看到下方 Token 与管理项，失联告警仅投递给本空间管理员。`,
        `Ingest tokens belong directly to <code>space:${esc(shared.slug)}</code> (decoupled from individual accounts); read-only viewers never see tokens or management controls.`,
      )
    : tr(
        `基于当前身份 OIDC <code>sub=${esc(space?.tenantSub ?? hi.tenantSub ?? "self")}</code> 与 HKDF + AES-256-GCM 独立密文隔离，仅你本人登录后可见，其他管理员无法跨租户解密。`,
        `Encrypted per-tenant via OIDC <code>sub=${esc(space?.tenantSub ?? hi.tenantSub ?? "self")}</code> + HKDF + AES-256-GCM; visible only to your account.`,
      );

  const placeholderTargets = tr(
    "实验接口 = https://lab-demo.example.test/healthz\n文档服务 = https://docs.example.test/",
    "Lab API = https://lab-demo.example.test/healthz\nDocs Portal = https://docs.example.test/",
  );

  return `
    <section class="section-card" aria-label="${esc(tr("空间配置向导与接入凭证", "Space Onboarding & Ingest Credentials"))}" style="margin-bottom:16px">
      <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:12px">
        <div>
          <h2 style="margin:0">${esc(headingText)}</h2>
          <p class="region-subtitle" style="margin:3px 0 0">${subheadingHtml}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${demoBtnHtml}
          <span class="badge badge-ok mono">${esc(space?.encryption ?? "AES-256-GCM")}</span>
        </div>
      </div>
      ${newTokenBanner}
      ${sharedGovernanceHtml}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px;margin-bottom:14px">
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;min-width:0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
            <strong style="font-size:13px;min-width:0">${esc(tr("接入方式一（零安装）：网页直配云端定时探活", "Option 1 (Zero-Install): Cloud HTTP Availability Probes"))}</strong>
            <span class="badge badge-ok">${esc(tr("免服务器", "Agentless"))}</span>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted)">${esc(tr("无需部署脚本或签发 Token。每行填入一个公网可达的 HTTP/HTTPS 地址，由云端每 5 分钟自动加密巡检并绘图：", "No agent or token required. Enter one public HTTP/HTTPS endpoint per line for automated 5-minute encrypted probing:"))}</p>
          <input type="text" id="cloud-targets-site-name" value="${esc(savedSiteName)}" placeholder="${esc(shared ? tr("站点组名称（如：课题组公网推理端点）", "Group name (e.g. Lab Public Endpoints)") : tr("私人空间名称（如：我的实验与个人服务）", "Space name (e.g. Personal Services)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px;min-width:0;max-width:100%" />
          <textarea id="cloud-targets-textarea" rows="4" placeholder="${esc(placeholderTargets)}" class="mono" style="padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12px;resize:vertical;min-width:0;max-width:100%">${esc(savedTargetsLines)}</textarea>
          <div>
            <button type="button" id="save-cloud-targets-btn" class="btn btn-sm btn-primary">${esc(tr("保存并立即探测", "Save & Probe Now"))}</button>
          </div>
        </div>
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;min-width:0">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
            <strong style="font-size:13px;min-width:0">${esc(tr("接入方式二（内网 GPU 算力机 / NAS）：单文件零依赖探针", "Option 2 (LAN GPU Nodes / NAS): Zero-Dependency Single-File Probe"))}</strong>
            <a class="btn btn-sm" href="${esc(probeDownloadHref)}" download="private-probe.py">${esc(tr("下载 private-probe.py", "Download private-probe.py"))}</a>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted);overflow-wrap:anywhere">${tr(
            `适合无公网入站端口的共享 Linux GPU 工作站（普通账号免 <code>sudo</code>）、Mac Studio、PVE 或 NAS：签发下方 <code>opls_</code> 令牌后运行 <code>python3 private-probe.py --install --url ${esc(origin)} --token &lt;TOKEN&gt;</code>（可在 <code>private-probe.env</code> 配置 <code>PROBE_NODES</code> 一并汇总同网段多台算力机）：`,
            `Ideal for firewalled Linux GPU workstations (runs unprivileged without <code>sudo</code>), Mac Studio, Proxmox VE, or NAS: issue an <code>opls_</code> token below and run <code>python3 private-probe.py --install --url ${esc(origin)} --token &lt;TOKEN&gt;</code>:`,
          )}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input type="text" id="new-tenant-token-label" placeholder="${esc(shared ? tr("算力节点备注（如 gpu-4090-01、lab-nas）", "Node label (e.g. gpu-4090-01, lab-nas)") : tr("节点备注（如 home-mac 或 nas）", "Node label (e.g. home-mac or nas)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);flex:1 1 160px;min-width:0;max-width:100%;font-size:12.5px" />
            <button type="button" id="create-tenant-token-btn" class="btn btn-sm btn-primary">${esc(tr("生成令牌", "Generate Token"))}</button>
          </div>
          <div class="home-details-stack" style="margin-top:2px">${tokenRows}</div>
        </div>
      </div>
      <details style="font-size:12px;color:var(--text-muted)">
        <summary style="cursor:pointer;font-weight:500">${tr(
          "查看采集端推送 API 示例（支持随 payload 动态附带自定义 <code>topologyConfig</code>）",
          "View Ingest API cURL Example (supports custom <code>topologyConfig</code> in payload)",
        )}</summary>
        <pre class="mono" style="margin:8px 0 0;padding:10px 12px;border-radius:8px;background:var(--bg-subtle);border:1px solid var(--border);overflow-x:auto;white-space:pre">curl -fsS -X POST "${esc(origin)}/api/ingest/home-infra" \\
  -H "Authorization: Bearer opls_your_space_token" \\
  -H "Content-Type: application/json" \\
  -d '{"schemaVersion":2,"collectorHost":"gpu-node-01","collectedAt":"2026-12-22T00:00:00Z","nodes":[]}'</pre>
      </details>
    </section>
  `;
}

function isGroupExpanded(expanded: boolean | ReadonlySet<string>, groupId: string): boolean {
  return typeof expanded === "boolean" ? expanded : expanded.has(groupId);
}

export function resolveHomeDeviceTopoTarget(
  dev: HomeInfraSiteDevice,
  expanded: boolean | ReadonlySet<string>,
  override?: PrivateTopologyOverride,
): { targetTab: string; targetNodeId: string } {
  const resolved = resolveEffectiveTopology(override);
  const cfg = resolved.home;
  switch (resolved.matchHomeDeviceRole(dev)) {
    case "gateway":
      return { targetTab: "home", targetNodeId: cfg.gateway.id };
    case "sw-poe":
      return { targetTab: "home", targetNodeId: cfg.swPoe.id };
    case "sw-liyixue":
      return { targetTab: "home", targetNodeId: cfg.swLiyixue.id };
    case "ap-ceiling":
      return { targetTab: "home", targetNodeId: cfg.apCeiling.id };
    case "ups":
      return { targetTab: "home", targetNodeId: cfg.ups.id };
    case "rps":
      return { targetTab: "home", targetNodeId: cfg.rps.id };
    case "mesh-guest":
      return { targetTab: "home", targetNodeId: cfg.meshGuest.id };
    case "mesh-living":
      return { targetTab: "home", targetNodeId: cfg.meshLiving.id };
    case "camera":
      return { targetTab: "home", targetNodeId: cfg.camera.id };
    case "ap-2703":
      return {
        targetTab: "home",
        targetNodeId: isGroupExpanded(expanded, cfg.apGroups.wired2703.id)
          ? `ap:${dev.name}`
          : cfg.apGroups.wired2703.id,
      };
    case "ap-2603":
      return {
        targetTab: "home",
        targetNodeId: isGroupExpanded(expanded, cfg.apGroups.wired2603.id)
          ? `ap:${dev.name}`
          : cfg.apGroups.wired2603.id,
      };
    default:
      return { targetTab: "home", targetNodeId: "home-other-devs" };
  }
}

function resolveLocalNodeCanonical(
  id: string,
  fallbackName: string,
  category: string,
  resolved: ResolvedTenantTopology,
): {
  assetId: string;
  name: string;
  model: string;
  domain: InventoryRow["domain"];
  domains?: InventoryRow["domains"];
  domainLabel: string;
  entityKind: InventoryEntityKind;
  parentAssetId?: string;
  guestTag?: string;
  childCount?: number;
} {
  const cfg = resolved.home;
  switch (id) {
    case cfg.gateway.id:
      return {
        assetId: cfg.gateway.assetId,
        name: cfg.gateway.defaultName,
        model: cfg.gateway.defaultModel,
        domain: "network",
        domainLabel: tr("核心网关", "Core Gateway"),
        entityKind: "physical",
      };
    case cfg.r76s1.id:
      return {
        assetId: cfg.r76s1.assetId,
        name: cfg.r76s1.defaultName,
        model: cfg.r76s1.defaultModel,
        domain: "compute",
        domainLabel: tr("物理宿主机", "Hypervisor Host"),
        entityKind: "host",
        childCount: 1,
      };
    case cfg.router.id:
      return {
        assetId: cfg.router.assetId,
        name: cfg.router.defaultName,
        model: cfg.router.defaultModel,
        domain: "network",
        domains: ["network", "compute"],
        domainLabel: tr("分流边界路由", "Border Router"),
        entityKind: "vm",
        parentAssetId: cfg.r76s1.assetId,
        guestTag: "VM 100",
      };
    case cfg.r76s2.id:
      return {
        assetId: cfg.r76s2.assetId,
        name: cfg.r76s2.defaultName,
        model: cfg.r76s2.defaultModel,
        domain: "compute",
        domainLabel: tr("物理宿主机", "Hypervisor Host"),
        entityKind: "host",
        childCount: 2,
      };
    case cfg.unas.id:
      return {
        assetId: cfg.unas.assetId,
        name: cfg.unas.defaultName,
        model: cfg.unas.defaultModel,
        domain: "storage",
        domainLabel: tr("存储与 NAS", "Storage & NAS"),
        entityKind: "physical",
      };
    case cfg.rs422.id:
      return {
        assetId: cfg.rs422.assetId,
        name: cfg.rs422.defaultName,
        model: cfg.rs422.defaultModel,
        domain: "storage",
        domainLabel: tr("全闪热存储", "All-Flash NAS"),
        entityKind: "physical",
      };
    case cfg.haos.id:
      return {
        assetId: cfg.haos.assetId,
        name: cfg.haos.defaultName,
        model: cfg.haos.defaultModel,
        domain: "compute",
        domainLabel: tr("自动化中枢", "Automation Hub"),
        entityKind: "vm",
        parentAssetId: cfg.r76s2.assetId,
        guestTag: "VM 101",
      };
    case cfg.scrypted.id:
      return {
        assetId: cfg.scrypted.assetId,
        name: cfg.scrypted.defaultName,
        model: cfg.scrypted.defaultModel,
        domain: "compute",
        domainLabel: tr("视频桥接容器", "Video Bridge"),
        entityKind: "lxc",
        parentAssetId: cfg.r76s2.assetId,
        guestTag: "LXC 102",
      };
    case cfg.ups.id:
      return {
        assetId: cfg.ups.assetId,
        name: cfg.ups.defaultName,
        model: cfg.ups.defaultModel,
        domain: "power",
        domainLabel: tr("电源保护", "Power Protection"),
        entityKind: "physical",
      };
    case cfg.rps.id:
      return {
        assetId: cfg.rps.assetId,
        name: cfg.rps.defaultName,
        model: cfg.rps.defaultModel,
        domain: "power",
        domainLabel: tr("电源保护", "Power Protection"),
        entityKind: "physical",
      };
    default:
      return {
        assetId: id,
        name: fallbackName,
        model: category.toUpperCase(),
        domain:
          category === "nas"
            ? "storage"
            : category === "power"
              ? "power"
              : category === "gateway" || category === "router"
                ? "network"
                : "compute",
        domainLabel:
          category === "nas"
            ? tr("存储与 NAS", "Storage & NAS")
            : category === "power"
              ? tr("电源保护", "Power Protection")
              : category === "service"
                ? tr("公共底座服务", "Control & Shared Service")
                : tr("算力与服务", "Compute & Services"),
        entityKind: "physical",
      };
  }
}

function inventorySiteRank(row: InventoryRow, primaryHomeLabel: string): number {
  if (row.managedFriend) return 4;
  if (row.siteLabel === primaryHomeLabel) return 0;
  return 1;
}

function inventoryTierRank(row: InventoryRow): number {
  const id = row.assetId ?? "";
  const dl = row.domainLabel.toLowerCase();
  if (id.includes("-ont-") || id.includes("-cpe-") || (!row.parentAssetId && id.includes("-br-"))) return 10;
  if (id.includes("-gw-") || dl.includes("gateway") || row.domainLabel === tr("核心网关", "Core Gateway") || row.domainLabel === tr("站点网关", "Site Gateway")) return 20;
  if (id.includes("-sw-") || dl.includes("switch") || row.domainLabel === tr("核心交换", "Core Switch")) return 30;
  if (row.entityKind === "host" || id.includes("-hv-") || row.domain === "compute") return 40;
  if (row.domain === "storage" || id.includes("-nas-")) return 50;
  if (id.includes("-ap-") || id.includes("-wifi-") || dl.includes("wireless") || row.domainLabel === tr("无线 AP", "Wireless AP")) return 66;
  if (id.includes("-cam-") || id.includes("-kvm-") || dl.includes("protect")) return 70;
  if (id.includes("-pwr-ups")) return 80;
  if (id.includes("-pwr-rps")) return 81;
  if (row.domain === "power" || id.includes("-pwr-")) return 82;
  return 90;
}

function extractGuestVmid(tag?: string): number {
  if (!tag) return Number.MAX_SAFE_INTEGER;
  const m = /(\d+)/.exec(tag);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function compareGuestInventoryRows(a: InventoryRow, b: InventoryRow): number {
  const vmidDiff = extractGuestVmid(a.guestTag) - extractGuestVmid(b.guestTag);
  if (vmidDiff !== 0) return vmidDiff;
  if (a.entityKind !== b.entityKind) {
    if (a.entityKind === "vm") return -1;
    if (b.entityKind === "vm") return 1;
  }
  return (a.assetId ?? a.name).localeCompare(b.assetId ?? b.name, "en", { numeric: true });
}

export function buildInventoryRows(
  snap: HomeInfraStoredSnapshot,
  expanded: boolean | ReadonlySet<string>,
): InventoryRow[] {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const sites = Array.isArray(snap.sites) ? snap.sites : [];
  const localNodes = Array.isArray(snap.localNodes) ? snap.localNodes : [];
  const homeSite = sites.find((s) => !s.managedFriend && s.name.toLowerCase().includes("home")) ?? sites[0];
  const primaryHomeLabel = resolved.resolveSiteDisplayName(homeSite?.name ?? "home");

  const localRows: InventoryRow[] = [];
  for (const n of localNodes) {
    const fallbackName = pickLocale(n.name, n.nameEn);
    const canon = resolveLocalNodeCanonical(n.id, fallbackName, n.category, resolved);
    const metricText = nodeMetricsFromRecord(n.metrics)
      .slice(0, 3)
      .map((m) => `${m.label}: ${m.value}`)
      .join(" · ");
    const isSleeping = n.powerState === "sleeping";

    localRows.push({
      assetId: canon.assetId,
      name: canon.name,
      modelOrRole: canon.model,
      domain: canon.domain,
      domains: canon.domains,
      domainLabel: canon.domainLabel,
      entityKind: canon.entityKind,
      parentAssetId: canon.parentAssetId,
      guestTag: canon.guestTag,
      childCount: canon.childCount,
      siteLabel: primaryHomeLabel,
      ip: n.ip,
      state: n.state,
      powerState: n.powerState,
      statusText: isSleeping
        ? tr("休眠待机", "Sleeping")
        : n.ok
          ? typeof n.latencyMs === "number"
            ? tr(`在线 · ${n.latencyMs}ms`, `Online · ${n.latencyMs}ms`)
            : tr("在线", "Online")
          : tr("异常", "Fault"),
      summary: metricText || pickLocale(n.summary, n.summaryEn),
      targetTab: "home",
      targetNodeId: n.id,
      managedFriend: false,
    });
  }

  const siteRows: InventoryRow[] = [];
  for (const site of sites) {
    const isHome = !site.managedFriend && site.name.toLowerCase().includes("home");
    const friend = Boolean(site.managedFriend);
    const siteZh = resolved.resolveSiteDisplayName(site.name);
    for (const dev of site.devices ?? []) {
      if (isHome && HOME_DEDUP_LOCAL_SHORTNAMES.has(dev.shortname.toUpperCase())) {
        continue;
      }
      const isGw = isGatewayDevice(site, dev);
      const canon = resolved.resolveSiteDeviceCanonicalMeta(site.name, dev, isGw);
      const target = isHome
        ? resolveHomeDeviceTopoTarget(dev, expanded, snap.topologyConfig)
        : {
            targetTab: `site:${site.id}`,
            targetNodeId: isGw ? `site:${site.id}` : `${site.id}:${dev.name}`,
          };

      const homeRole = isHome ? resolved.matchHomeDeviceRole(dev) : null;
      const isPower = homeRole === "ups" || homeRole === "rps";
      const isCamera = homeRole === "camera" || dev.productLine === "protect";
      const isSwitch = HOME_SWITCH_SHORTNAMES.has(dev.shortname.toUpperCase());
      siteRows.push({
        assetId: canon.assetId,
        name: canon.displayName,
        modelOrRole: dev.model,
        domain: isPower ? "power" : "network",
        domainLabel: isPower
          ? tr("电源保护", "Power Protection")
          : isSwitch
            ? tr("核心交换", "Core Switch")
            : isGw
              ? tr("站点网关", "Site Gateway")
              : isCamera
                ? tr("Protect 安防", "Protect Security")
                : tr("无线 AP", "Wireless AP"),
        entityKind: "physical",
        siteLabel: siteZh,
        ip: dev.ip || "--",
        state: deviceStatusToHealth(dev.status, friend),
        statusText: unifiStatusZh(dev.status),
        summary: [dev.shortname, dev.version ? `v${dev.version}` : ""].filter(Boolean).join(" · "),
        targetTab: target.targetTab,
        targetNodeId: target.targetNodeId,
        managedFriend: friend,
      });
    }
  }

  const combined = [...localRows, ...siteRows];
  const guestsByHost = new Map<string, InventoryRow[]>();
  const rootRows: InventoryRow[] = [];

  for (const r of combined) {
    if (r.parentAssetId) {
      const list = guestsByHost.get(r.parentAssetId) ?? [];
      list.push(r);
      guestsByHost.set(r.parentAssetId, list);
    } else {
      rootRows.push(r);
    }
  }

  rootRows.sort((a, b) => {
    const siteDiff = inventorySiteRank(a, primaryHomeLabel) - inventorySiteRank(b, primaryHomeLabel);
    if (siteDiff !== 0) return siteDiff;
    if (a.siteLabel !== b.siteLabel) {
      const labelDiff = a.siteLabel.localeCompare(b.siteLabel, "zh-CN");
      if (labelDiff !== 0) return labelDiff;
    }
    const tierDiff = inventoryTierRank(a) - inventoryTierRank(b);
    if (tierDiff !== 0) return tierDiff;
    return (a.assetId ?? a.name).localeCompare(b.assetId ?? b.name, "en", { numeric: true });
  });
  for (const list of guestsByHost.values()) {
    list.sort(compareGuestInventoryRows);
  }

  const orderedRows: InventoryRow[] = [];
  const emitted = new Set<InventoryRow>();
  for (const r of rootRows) {
    orderedRows.push(r);
    emitted.add(r);
    const guests = r.assetId ? (guestsByHost.get(r.assetId) ?? []) : [];
    for (const g of guests) {
      orderedRows.push(g);
      emitted.add(g);
    }
  }
  for (const r of combined) {
    if (!emitted.has(r)) {
      orderedRows.push(r);
    }
  }

  return orderedRows;
}

export function renderInventorySection(snap: HomeInfraStoredSnapshot, state: HomeInfraPageState): string {
  const allInventory = buildInventoryRows(snap, state.expandedGroups);
  const filteredInventory = allInventory.filter((row) => {
    if (!state.showFriendDevices && row.managedFriend) return false;
    if (state.domainFilter !== "all") {
      return row.domains ? row.domains.includes(state.domainFilter) : row.domain === state.domainFilter;
    }
    return true;
  });

  const visibleHostAssetIds = new Set(
    filteredInventory.filter((r) => r.entityKind === "host" && r.assetId).map((r) => r.assetId!),
  );

  const visibleTotalCount = allInventory.filter((r) => state.showFriendDevices || !r.managedFriend).length;
  const filterPills: Array<{ id: InventoryDomainFilter; label: string }> = [
    { id: "all", label: tr(`全部 (${visibleTotalCount})`, `All (${visibleTotalCount})`) },
    { id: "network", label: tr("网络与站点", "Network & Sites") },
    { id: "compute", label: tr("算力与虚拟化", "Compute & Virtualization") },
    { id: "storage", label: tr("存储与 NAS", "Storage & NAS") },
    { id: "power", label: tr("电源保护", "Power Protection") },
  ];

  const renderEntityBadge = (r: InventoryRow): string => {
    if (r.entityKind === "host") {
      return `<span class="inv-kind-pill inv-kind-host">${esc(r.childCount ? tr(`物理宿主机 · ${r.childCount} 负载`, `Hypervisor · ${r.childCount} guests`) : tr("物理宿主机", "Hypervisor"))}</span>`;
    }
    if (r.entityKind === "vm") {
      return `<span class="inv-kind-pill inv-kind-vm">${esc(r.guestTag ?? "VM")}</span>`;
    }
    if (r.entityKind === "lxc") {
      return `<span class="inv-kind-pill inv-kind-lxc">${esc(r.guestTag ?? "LXC")}</span>`;
    }
    return `<span class="inv-kind-pill inv-kind-physical">${esc(tr("物理设备", "Physical"))}</span>`;
  };

  const inventoryRowsHtml =
    filteredInventory.length > 0
      ? filteredInventory
          .map((r) => {
            const isNestedGuest = Boolean(r.parentAssetId) && visibleHostAssetIds.has(r.parentAssetId!);
            const rowCls = [
              "inventory-row",
              r.entityKind === "host" ? "inv-row-host" : "",
              isNestedGuest ? "inv-row-guest" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return `
          <tr class="${rowCls}" data-jump-tab="${esc(r.targetTab)}" data-jump-node="${esc(r.targetNodeId)}" tabindex="0" title="${esc(tr("点击在上方拓扑图中定位此节点", "Click to highlight this node in the topology above"))}">
            <th scope="row">
              <div class="inv-name-cell">
                ${isNestedGuest ? `<span class="inv-tree-branch" aria-hidden="true">└</span>` : ""}
                <span class="status-dot ${r.powerState === "sleeping" ? "status-sleeping" : `status-${esc(r.state)}`}"></span>
                <div style="min-width:0">
                  <div class="inv-name-line">
                    <span>${esc(localizeDynamicText(r.name))}</span>
                    ${renderEntityBadge(r)}
                  </div>
                  <div class="resource-id-sub mono">${r.assetId ? `<span class="inv-asset-id">${esc(r.assetId)}</span> · ` : ""}${esc(r.modelOrRole)}${!isNestedGuest && r.parentAssetId ? esc(tr(` · 宿主 ${r.parentAssetId}`, ` · Host ${r.parentAssetId}`)) : ""}</div>
                </div>
              </div>
            </th>
            <td data-label="${esc(tr("站点 / 分域", "Site / Domain"))}">${esc(localizeDynamicText(r.siteLabel))} · ${esc(r.domainLabel)}</td>
            <td data-label="${esc(tr("内网 IP", "LAN IP"))}" class="mono">${esc(localizeDynamicText(r.ip))}</td>
            <td data-label="${esc(tr("状态", "Status"))}"><span class="badge ${r.managedFriend ? "badge-neutral" : r.powerState === "sleeping" ? "badge-sleeping" : badgeClassForState(r.state)}">${esc(r.statusText)}</span></td>
            <td data-label="${esc(tr("摘要", "Summary"))}">${esc(localizeDynamicText(r.summary))}</td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">${esc(tr("当前筛选条件下无设备条目", "No devices match the active filter"))}</td></tr>`;

  return `
    <section class="section-card" aria-label="${esc(tr("分类设备与资产台账", "Device & Asset Inventory"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("分类设备台账", "Categorized Device Inventory"))}</h2>
          <p class="region-subtitle">${esc(tr("物理设备、虚拟化宿主机与虚机 / LXC 容器层级台账（点击任意行可在上方拓扑图高亮定位）", "Hierarchical ledger of physical devices, hypervisor hosts, and VM / LXC guests (click any row to locate in topology)"))}</p>
        </div>
        <div class="inv-controls">
          <div class="inv-filters" role="group" aria-label="${esc(tr("设备分域筛选", "Domain filters"))}">
            ${filterPills
              .map(
                (p) =>
                  `<button type="button" class="btn btn-sm ${state.domainFilter === p.id ? "btn-toggle-active" : ""}" data-domain-filter="${p.id}">${esc(p.label)}</button>`,
              )
              .join("")}
          </div>
          <label class="check-field" style="font-size:0.8rem">
            <input type="checkbox" id="toggle-friend-devices" ${state.showFriendDevices ? "checked" : ""} /> ${esc(tr("显示外部站点", "Show External Sites"))}
          </label>
        </div>
      </div>
      <div class="table-wrapper" tabindex="0">
        <table class="billing-table home-inventory-table">
          <thead>
            <tr>
              <th>${esc(tr("资产名称与编码", "Asset Name & ID"))}</th>
              <th>${esc(tr("站点与分域", "Site & Domain"))}</th>
              <th>${esc(tr("内网地址", "LAN Address"))}</th>
              <th>${esc(tr("实时状态", "Live Status"))}</th>
              <th>${esc(tr("核心参数", "Key Metrics"))}</th>
            </tr>
          </thead>
          <tbody>${inventoryRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;
}

function fmtUptime(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || seconds <= 0) return "";
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  return days > 0 ? tr(`${days}天 ${hrs}小时`, `${days}d ${hrs}h`) : tr(`${hrs}小时`, `${hrs}h`);
}

function resolvePveHostCanonical(
  host: HomeInfraPveHostVitals,
  resolved: ResolvedTenantTopology,
): { name: string; model: string } {
  const cfg = resolved.home;
  if (host.nodeId === cfg.r76s1.id || host.id === cfg.r76s1.assetId) {
    return { name: cfg.r76s1.defaultName, model: cfg.r76s1.defaultModel };
  }
  if (host.nodeId === cfg.r76s2.id || host.id === cfg.r76s2.assetId) {
    return { name: cfg.r76s2.defaultName, model: cfg.r76s2.defaultModel };
  }
  return { name: host.displayName, model: "" };
}

function renderPveHostCard(
  host: HomeInfraPveHostVitals,
  resolved: ResolvedTenantTopology,
  opts: { canManage?: boolean; computeClusterLayout?: boolean } = {},
): string {
  const canonHost = resolvePveHostCanonical(host, resolved);
  const isInferenceService = host.nodeMode === "inference_service";
  const hasMem = host.memTotalMib > 0;
  const memUsed = hasMem ? Math.max(0, host.memTotalMib - host.memAvailMib) : 0;
  const memPct = hasMem ? Math.round((memUsed / host.memTotalMib) * 100) : 0;
  const hasDisk = host.diskUsedPct > 0 || hasMem;
  const uptimeStr = fmtUptime(host.uptimeSec);
  const effCpuPct = typeof host.cpuUtilPct1m === "number" ? host.cpuUtilPct1m : host.cpuPct;

  const statBits = [
    typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0
      ? tr(`${host.cpuCoresTotal} 核`, `${host.cpuCoresTotal} Cores`)
      : null,
    typeof effCpuPct === "number" ? `CPU ${effCpuPct.toFixed(1)}%` : null,
    typeof host.tempC === "number" ? `${host.tempC.toFixed(1)}°C` : null,
    hasMem ? tr(`1m 负载 ${host.load1.toFixed(2)}`, `1m Load ${host.load1.toFixed(2)}`) : null,
    uptimeStr ? tr(`已运行 ${uptimeStr}`, `Up ${uptimeStr}`) : null,
    typeof host.staleMinutes === "number" && !host.ok
      ? tr(`失联 ${Math.round(host.staleMinutes)}m`, `Stale ${Math.round(host.staleMinutes)}m`)
      : null,
  ].filter(Boolean);

  const gpus = Array.isArray(host.gpus) ? host.gpus : [];
  const discreteGpus = gpus.filter((g) => g.vendor !== "apple");
  const appleGpus = gpus.filter((g) => g.vendor === "apple");

  let gpuBlockHtml = "";
  let legacyGpuMetersHtml = "";

  if (opts.computeClusterLayout && discreteGpus.length > 0) {
    let freeCount = 0;
    let holdCount = 0;
    let usedVramMib = 0;
    let totalVramMib = 0;
    let utilSum = 0;
    for (const g of discreteGpus) {
      const util = typeof g.utilPct === "number" ? Math.max(0, Math.min(100, g.utilPct)) : 0;
      const vu = typeof g.vramUsedMib === "number" ? g.vramUsedMib : 0;
      const vt = typeof g.vramTotalMib === "number" ? g.vramTotalMib : 0;
      usedVramMib += vu;
      totalVramMib += vt;
      utilSum += util;
      const cardState = classifyGpuCardState(g, isInferenceService);
      if (cardState === "free") freeCount += 1;
      else if (cardState === "hold") holdCount += 1;
    }
    const avgUtil = discreteGpus.length > 0 ? utilSum / discreteGpus.length : 0;
    const firstModel = discreteGpus[0]?.name ?? "GPU";
    const modelHeader = `${discreteGpus.length}× ${firstModel}${
      totalVramMib > 0
        ? ` · ${tr(`显存 ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`, `VRAM ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`)}`
        : ""
    }`;
    const groupSummaryBadge = isInferenceService
      ? `<span class="inv-kind-pill inv-kind-service">${esc(tr(`公共推理常驻 · 均载 ${avgUtil.toFixed(0)}%`, `Inference Service · Avg ${avgUtil.toFixed(0)}%`))}</span>`
      : freeCount > 0
        ? `<span class="badge badge-ok">${esc(tr(`空闲 ${freeCount}/${discreteGpus.length} 卡`, `${freeCount}/${discreteGpus.length} Free`))}</span>`
        : holdCount > 0
          ? `<span class="badge badge-warn">${esc(tr(`${holdCount} 卡可协调`, `${holdCount} Coordinatable`))}</span>`
          : `<span class="badge badge-neutral">${esc(tr("全部在跑", "All Active"))}</span>`;

    const slotTilesHtml = discreteGpus
      .map((g) => {
        const hasVram = typeof g.vramTotalMib === "number" && g.vramTotalMib > 0 && typeof g.vramUsedMib === "number";
        const vramPct = hasVram ? Math.min(100, Math.round((g.vramUsedMib! / g.vramTotalMib!) * 100)) : 0;
        const util = typeof g.utilPct === "number" ? Math.max(0, Math.min(100, g.utilPct)) : 0;
        const barPct = Math.max(util, vramPct);
        const cardState = classifyGpuCardState(g, isInferenceService);
        const isIdle = cardState === "free";
        const isLowUtilHold = cardState === "hold";
        const isBusy = !isInferenceService && (util >= 75 || vramPct >= 85);

        const tileCls = [
          "gpu-slot-tile",
          isInferenceService ? "is-service" : isIdle ? "is-free" : isLowUtilHold ? "is-hold" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const cardPrefix =
          g.vendor === "ppu"
            ? `PPU #${g.index}`
            : g.vendor === "ascend"
              ? `NPU #${g.index}`
              : `GPU #${g.index}`;

        const extractedOwners = extractGpuCardOwners(g, typeof g.vramUsedMib === "number" ? g.vramUsedMib : 0);
        const rawSvcSlot =
          cardState === "service"
            ? (extractedOwners[0]?.serviceName || extractedOwners[0]?.label || (g.owners?.[0] ?? "")).trim()
            : "";
        const specificSvcSlot =
          rawSvcSlot && !GENERIC_SVC_OWNERS.has(rawSvcSlot) ? localizeDynamicText(rawSvcSlot) : "";
        const ownerShort =
          cardState !== "service" && extractedOwners.length > 0
            ? localizeDynamicText(extractedOwners[0]!.label)
            : "";

        const tagText = isInferenceService
          ? specificSvcSlot || tr("推理常驻", "Service")
          : isIdle
            ? tr("空闲可用", "Free")
            : isLowUtilHold
              ? ownerShort
                ? tr(`${ownerShort} · 可协调`, `${ownerShort} · Hold`)
                : tr("低算力可协调", "Idle Hold")
              : ownerShort
                ? ownerShort
                : isBusy
                  ? tr("高负载", "High Load")
                  : tr("运行中", "Active");

        const metricBits = [
          typeof g.utilPct === "number" ? tr(`算力 ${g.utilPct.toFixed(0)}%`, `Util ${g.utilPct.toFixed(0)}%`) : null,
          hasVram
            ? `${(g.vramUsedMib! / 1024).toFixed(1)}/${(g.vramTotalMib! / 1024).toFixed(0)}G`
            : null,
          typeof g.tempC === "number" ? `${g.tempC.toFixed(0)}°C` : null,
          typeof g.powerW === "number" ? `${g.powerW.toFixed(0)}W` : null,
          typeof g.fanPct === "number" ? tr(`扇${g.fanPct.toFixed(0)}%`, `Fan ${g.fanPct.toFixed(0)}%`) : null,
        ].filter(Boolean);

        const ownerTooltipList =
          !isInferenceService && extractedOwners.length > 0
            ? `${tr("占用", "Owner")}: ${extractedOwners.map((o) => localizeDynamicText(o.label)).join(", ")}`
            : tagText;

        const fullTooltip = [`${cardPrefix} · ${g.name}`, metricBits.join(" · "), ownerTooltipList].join(" | ");

        return `
          <div class="${tileCls}" title="${esc(fullTooltip)}">
            <div class="gpu-slot-top">
              <span class="gpu-slot-id mono">${esc(cardPrefix)}</span>
              <span class="gpu-slot-tag mono">${esc(tagText)}</span>
            </div>
            <div class="gpu-slot-metrics mono">${esc(metricBits.join(" · "))}</div>
            <div class="budget-meter" style="height:4px"><div class="budget-meter-fill ${isBusy || isLowUtilHold ? "warn" : ""}" style="width:${barPct}%"></div></div>
          </div>`;
      })
      .join("");

    gpuBlockHtml = `
      <div class="host-gpu-block">
        <div class="host-gpu-block-head">
          <span class="host-gpu-block-model mono">${esc(modelHeader)}</span>
          ${groupSummaryBadge}
        </div>
        <div class="gpu-slot-grid">${slotTilesHtml}</div>
      </div>`;
  } else if (gpus.length > 0) {
    legacyGpuMetersHtml = gpus
      .map((g) => {
        const hasVram = typeof g.vramTotalMib === "number" && g.vramTotalMib > 0 && typeof g.vramUsedMib === "number";
        const vramPct = hasVram ? Math.min(100, Math.round((g.vramUsedMib! / g.vramTotalMib!) * 100)) : 0;
        if (g.vendor === "apple") {
          return `
            <div class="collector-meter-item">
              <div class="collector-meter-label"><span>${esc(tr("统一内存 GPU", "Unified GPU"))} · ${esc(g.name)}</span><span class="mono">${esc(hasVram ? `${(g.vramUsedMib! / 1024).toFixed(1)} / ${(g.vramTotalMib! / 1024).toFixed(1)} GiB (${vramPct}%)` : tr("已启用", "Active"))}</span></div>
              ${hasVram ? `<div class="budget-meter"><div class="budget-meter-fill ${vramPct >= 88 ? "warn" : ""}" style="width:${vramPct}%"></div></div>` : ""}
            </div>`;
        }
        const util = typeof g.utilPct === "number" ? Math.max(0, Math.min(100, g.utilPct)) : 0;
        const barPct = Math.max(util, vramPct);
        const isBusy = !isInferenceService && (util >= 75 || vramPct >= 85);
        const cardPrefix = g.vendor === "ppu" ? `PPU #${g.index}` : g.vendor === "ascend" ? `NPU #${g.index}` : `GPU #${g.index}`;
        const rightBits = [
          typeof g.utilPct === "number" ? tr(`算力 ${g.utilPct.toFixed(0)}%`, `Util ${g.utilPct.toFixed(0)}%`) : null,
          hasVram ? `${(g.vramUsedMib! / 1024).toFixed(1)}/${(g.vramTotalMib! / 1024).toFixed(0)} GiB` : null,
          typeof g.tempC === "number" ? `${g.tempC.toFixed(0)}°C` : null,
        ].filter(Boolean);
        return `
          <div class="collector-meter-item">
            <div class="collector-meter-label"><span>${esc(cardPrefix)} · ${esc(g.name)}</span><span class="mono">${esc(rightBits.join(" · "))}</span></div>
            <div class="budget-meter"><div class="budget-meter-fill ${isBusy ? "warn" : ""}" style="width:${barPct}%"></div></div>
          </div>`;
      })
      .join("");
  }

  const appleMetersHtml =
    opts.computeClusterLayout && appleGpus.length > 0
      ? appleGpus
          .map((g) => {
            const hasVram = typeof g.vramTotalMib === "number" && g.vramTotalMib > 0 && typeof g.vramUsedMib === "number";
            const vramPct = hasVram ? Math.min(100, Math.round((g.vramUsedMib! / g.vramTotalMib!) * 100)) : 0;
            return `
              <div class="collector-meter-item span-full">
                <div class="collector-meter-label"><span>${esc(tr("统一内存 GPU", "Unified GPU"))} · ${esc(g.name)}</span><span class="mono">${esc(hasVram ? `${(g.vramUsedMib! / 1024).toFixed(1)} / ${(g.vramTotalMib! / 1024).toFixed(1)} GiB (${vramPct}%)` : tr("已启用", "Active"))}</span></div>
                ${hasVram ? `<div class="budget-meter"><div class="budget-meter-fill ${vramPct >= 88 ? "warn" : ""}" style="width:${vramPct}%"></div></div>` : ""}
              </div>`;
          })
          .join("")
      : "";

  const rootVolumeObj = (host.storageVolumes ?? []).find((v) => v.mount === "/" || v.label === ROOT_VOLUME_CN);
  const extraVolumes = (host.storageVolumes ?? []).filter((v) => v.mount !== "/" && v.label !== ROOT_VOLUME_CN);
  const extraVolumeMetersHtml = extraVolumes
    .map((v) => {
      const cleanVolName = localizeDynamicText(stripRedundantHostPrefix(v.label || v.shortTitle || v.id, host.hostName));
      return `
        <div class="collector-meter-item">
          <div class="collector-meter-label"><span title="${esc(`${v.mount} (${cleanVolName})`)}">${esc(tr("本地卷", "Volume"))} · ${esc(cleanVolName)}</span><span class="mono">${esc(fmtStorageGib(v.usedGib))} / ${esc(fmtStorageGib(v.totalGib))} (${v.usedPct.toFixed(0)}%)</span></div>
          <div class="budget-meter"><div class="budget-meter-fill ${v.usedPct >= 88 ? "warn" : ""}" style="width:${Math.min(100, v.usedPct)}%"></div></div>
        </div>`;
    })
    .join("");

  const cpuPctNum = typeof effCpuPct === "number" ? Math.max(0, Math.min(100, effCpuPct)) : null;
  const cpuMeterHtml =
    opts.computeClusterLayout && cpuPctNum !== null
      ? `<div class="collector-meter-item">
          <div class="collector-meter-label"><span>${esc(tr("CPU 利用率", "CPU Util"))}</span><span class="mono">${esc(typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0 ? `${cpuPctNum.toFixed(1)}% · Load ${(host.load1 || 0).toFixed(1)} / ${host.cpuCoresTotal}c` : `${cpuPctNum.toFixed(1)}%`)}</span></div>
          <div class="budget-meter"><div class="budget-meter-fill ${cpuPctNum >= 88 ? "warn" : ""}" style="width:${cpuPctNum}%"></div></div>
        </div>`
      : "";

  const rootRightLabel = rootVolumeObj
    ? `${fmtStorageGib(rootVolumeObj.usedGib)} / ${fmtStorageGib(rootVolumeObj.totalGib)} (${host.diskUsedPct.toFixed(0)}%)`
    : `${host.diskUsedPct.toFixed(1)}%`;

  const guestsHtml =
    host.guests && host.guests.length > 0
      ? `<div class="pve-host-guests">${host.guests
          .map(
            (g) =>
              `<span class="badge ${g.status === "running" ? "badge-ok" : g.status === "unknown" ? "badge-neutral" : "badge-bad"} mono">${esc(g.vmid)} ${esc(g.name)} · ${esc(guestStatusLabel(g.status))}</span>`,
          )
          .join("")}</div>`
      : "";

  const metersGridCls = opts.computeClusterLayout ? "host-sys-grid" : "collector-meters";
  const metersHtml =
    hasMem || gpuBlockHtml || legacyGpuMetersHtml || extraVolumeMetersHtml
      ? `
      ${gpuBlockHtml}
      <div class="${metersGridCls}">
        ${legacyGpuMetersHtml}
        ${appleMetersHtml}
        ${cpuMeterHtml}
        ${
          hasMem
            ? `<div class="collector-meter-item">
                <div class="collector-meter-label"><span>${esc(tr("内存占用", "RAM Usage"))}</span><span class="mono">${(memUsed / 1024).toFixed(0)} / ${(host.memTotalMib / 1024).toFixed(0)} GiB (${memPct}%)</span></div>
                <div class="budget-meter"><div class="budget-meter-fill ${memPct >= 88 ? "warn" : ""}" style="width:${memPct}%"></div></div>
              </div>`
            : ""
        }
        ${
          hasDisk
            ? `<div class="collector-meter-item">
                <div class="collector-meter-label"><span>${esc(tr("根分区占用", "Root Disk"))}</span><span class="mono">${esc(rootRightLabel)}</span></div>
                <div class="budget-meter"><div class="budget-meter-fill ${host.diskUsedPct >= 85 ? "warn" : ""}" style="width:${Math.min(100, host.diskUsedPct)}%"></div></div>
              </div>`
            : ""
        }
        ${extraVolumeMetersHtml}
      </div>`
      : `<p class="home-empty-hint">${esc(tr("已通过 HTTPS 探活在线；配置只读 API 令牌后将自动展现内存与根磁盘指标。", "Online via HTTPS probe; configure a read-only API token to display RAM and root disk vitals."))}</p>`;

  const removeCollectorBtn =
    !host.ok && host.collectorHost && opts.canManage
      ? `<button type="button" class="btn btn-sm" data-remove-collector="${esc(host.collectorHost)}" title="${esc(tr("从该共享空间中移除已下线或退役的算力节点", "Remove decommissioned or offline compute node from this shared space"))}">${esc(tr("移除离线节点", "Remove Offline Node"))}</button>`
      : "";

  const idSegments = [
    host.id,
    canonHost.model || null,
    host.hostName && host.hostName !== host.id ? host.hostName : null,
    localizeDynamicText(host.ip),
  ].filter(Boolean);

  const isSleeping = host.powerState === "sleeping";
  const showCardSsh = Boolean(
    opts.computeClusterLayout && host.sshCommand && host.ip !== MASKED_IP_CN && host.ok && !isSleeping,
  );
  const cardSshBtn = showCardSsh
    ? `<button type="button" class="btn-copy-ssh mono" data-copy-text="${esc(host.sshCommand!)}" title="${esc(tr("一键复制 SSH 登录命令", "Copy SSH login command"))}">${esc(host.sshCommand!)}</button>`
    : "";
  const remoteBtn =
    host.remoteUrl && host.ip !== MASKED_IP_CN
      ? `<a class="btn-remote-desk" href="${esc(host.remoteUrl)}" target="_blank" rel="noopener noreferrer"><span>${esc(pickLocale(host.remoteLabel, host.remoteLabelEn) || tr("远控桌面", "Remote Desk"))}</span><span aria-hidden="true">↗</span></a>`
      : "";
  const stateBadge = isSleeping
    ? `<span class="badge badge-sleeping">${esc(tr("休眠待机", "Sleeping"))}</span>`
    : `<span class="badge ${badgeClassForState(host.state)}">${esc(infraStateLabel(host.state))}</span>`;

  return `
    <div class="pve-host-card" data-jump-tab="home" data-jump-node="${esc(host.nodeId)}" tabindex="0" role="button">
      <div class="pve-host-card-head">
        <div>
          <div class="pve-host-title-row">
            <span class="status-dot ${isSleeping ? "status-sleeping" : `status-${esc(host.state)}`}"></span>
            <strong>${esc(localizeDynamicText(pickLocale(canonHost.name, host.displayNameEn)))}</strong>
            ${host.roleLabel ? `<span class="badge ${isInferenceService ? "inv-kind-service" : "badge-neutral"}">${esc(localizeDynamicText(pickLocale(host.roleLabel, host.roleLabelEn)))}</span>` : host.isCollector ? `<span class="badge badge-neutral">${esc(tr("主采集节点", "Primary Collector"))}</span>` : ""}
          </div>
          <div class="pve-host-sub-row">
            <span class="resource-id-sub mono">${esc(idSegments.join(" · "))}</span>
            ${cardSshBtn}
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;flex-shrink:0">
          ${remoteBtn}
          ${removeCollectorBtn}
          ${stateBadge}
        </div>
      </div>
      ${statBits.length > 0 ? `<div class="pve-host-stats mono">${statBits.map((b) => `<span>${esc(b!)}</span>`).join("")}</div>` : ""}
      ${metersHtml}
      ${guestsHtml}
    </div>
  `;
}

export function renderBackupsSection(snap: HomeInfraStoredSnapshot): string {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const sites = Array.isArray(snap.sites) ? snap.sites : [];
  const backups = Array.isArray(snap.backups) ? snap.backups : [];
  const isComputeCluster =
    sites[0]?.model === "Shared Compute Cluster" ||
    resolveSnapshotHosts(snap).some((h) => (h.gpus?.length ?? 0) > 0);
  const rightMetaLabel = isComputeCluster
    ? tr("集群快照与冷备校验", "Cluster Snapshot & Archive Check")
    : `${resolved.home.unas.defaultName} · NFS / Snapshot`;
  const backupsOk = backups.filter((b) => b.ok).length;
  const cardsHtml =
    backups.length > 0
      ? backups
          .map(
            (b) => `
        <article class="home-backup-card">
          <div class="home-backup-card-head">
            <div class="inv-name-cell">
              <span class="status-dot status-${b.ok ? "operational" : "degraded"}"></span>
              <strong>${esc(localizeDynamicText(b.name))}</strong>
            </div>
            <span class="badge ${b.ok ? "badge-ok" : "badge-warn"}">${esc(b.ok ? tr("正常", "Healthy") : tr("需关注", "Attention"))}${typeof b.ageHours === "number" ? esc(tr(` · ${b.ageHours.toFixed(1)}h 前`, ` · ${b.ageHours.toFixed(1)}h ago`)) : ""}</span>
          </div>
          <div class="home-backup-meta">${esc(localizeDynamicText(b.detail))}</div>
          ${b.latestFile || b.sizeBytes ? `<div class="home-backup-file mono">${esc(b.latestFile ?? "")}${b.sizeBytes ? ` (${fmtBytes(b.sizeBytes)})` : ""}</div>` : ""}
        </article>`,
          )
          .join("")
      : `<p class="home-empty-hint">${esc(tr("暂无备份任务记录", "No backup job records reported"))}</p>`;

  return `
    <section class="section-card home-backups-section" aria-label="${esc(tr("异机备份与快照", "Offsite Backups & Snapshots"))}">
      <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:12px">
        <div class="subpack-title">
          <h2 style="margin:0">${esc(tr("异机备份与快照", "Offsite Backups & Snapshots"))}</h2>
          <span class="badge ${backupsOk === backups.length ? "badge-ok" : "badge-warn"}">${backupsOk}/${backups.length} ${esc(tr("正常", "Healthy"))}</span>
        </div>
        <span class="mono" style="font-size:0.75rem;color:var(--text-muted)">${esc(rightMetaLabel)}</span>
      </div>
      <div class="home-backup-grid">${cardsHtml}</div>
    </section>
  `;
}

export function renderOpsSplitSection(
  hi: HomeInfraView,
  snap: HomeInfraStoredSnapshot,
  generatedAt: string,
  buildDateSeriesFn: (days: number, endIso: string) => string[],
): string {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const canManageHosts = hi.sharedSpace ? hi.sharedSpace.canManage : true;
  const hosts = resolveSnapshotHosts(snap);
  const hasMultiSiteTopology =
    snap.sites.length > 1 || snap.sites.some((s) => (s.devices?.length ?? 0) > 0);
  const isComputeCluster =
    Boolean(hi.sharedSpace) ||
    Boolean(snap.scheduler) ||
    (snap.userResources?.length ?? 0) > 0 ||
    (!hasMultiSiteTopology && (hosts.some((h) => (h.gpus?.length ?? 0) > 0) || hosts.length > 3));
  const fleetMonitorActive = shouldRenderFleetHostMonitor(snap, { isComputeClusterMode: isComputeCluster });
  const hypervisorOnlyHosts = hosts.filter((h) => (h.guests?.length ?? 0) > 0);
  const displayHosts =
    !isComputeCluster && fleetMonitorActive && hypervisorOnlyHosts.length > 0
      ? hypervisorOnlyHosts
      : hosts;

  const dates30 = buildDateSeriesFn(30, generatedAt || snap.receivedAt);
  const histMap = new Map(hi.history.map((h) => [h.dayUtc, h]));
  const barCells = dates30
    .map((day, idx) => {
      const h = histMap.get(day);
      let st: HealthState = "unknown";
      if (h && h.totalTicks > 0) {
        if (h.offlineTicks > 0 && h.offlineTicks / h.totalTicks >= 0.05) st = "outage";
        else if (h.offlineTicks > 0 || h.degradedTicks > 0) st = "degraded";
        else if (h.okTicks > 0) st = "operational";
      }
      return `<button type="button" class="bar-cell" data-home-day="${esc(day)}" data-day-idx="${idx}" data-state="${st}" aria-label="${esc(day)} (UTC) ${esc(infraStateLabel(st))}"></button>`;
    })
    .join("");

  const deadmanStatusBadge =
    hi.deadman.status === "stale"
      ? `<span class="badge badge-bad">${esc(tr("已触发失联告警", "Stale Alert Active"))}</span>`
      : hi.deadman.status === "ok"
        ? `<span class="badge badge-ok">${esc(tr("在线守护中", "Watchdog Active"))}</span>`
        : `<span class="badge badge-neutral">${esc(tr("初始化中", "Initializing"))}</span>`;

  const eventRows = hi.deadman.recentEvents
    .map(
      (ev) => `
      <div class="mini-item">
        <div style="min-width:0">
          <strong>${esc(localizeDynamicText(ev.summary))}</strong>
          <div class="resource-id-sub">${esc(fmtLocalTime(ev.at))} · ${esc(localizeDynamicText(ev.detail))}</div>
        </div>
        ${deliveryStatusBadge(ev.status)}
      </div>`,
    )
    .join("");

  const badgeTargetHosts = isComputeCluster ? hosts : displayHosts;
  const healthyHosts = badgeTargetHosts.filter((h) => h.ok || h.powerState === "sleeping").length;
  const hostBadge =
    badgeTargetHosts.length > 0
      ? `<span class="badge ${healthyHosts === badgeTargetHosts.length ? "badge-ok" : "badge-warn"}">${healthyHosts}/${badgeTargetHosts.length} ${esc(tr("正常", "Healthy"))}</span>`
      : "";

  if (isComputeCluster && hosts.length > 0) {
    const aiHosts = hosts.filter((h) => (h.gpus ?? []).some((g) => g.vendor !== "apple"));
    const cpuHosts = hosts.filter((h) => !(h.gpus ?? []).some((g) => g.vendor !== "apple"));

    const aiTierHtml =
      aiHosts.length > 0
        ? `
        <div class="compute-host-tier">
          <div class="compute-host-tier-head">
            <h3 class="compute-host-tier-title">
              <span>${esc(tr(`AI 训练与推理宿主机（${aiHosts.length} 台）`, `AI Training & Inference Hosts (${aiHosts.length})`))}</span>
            </h3>
            <span class="resource-id-sub">${esc(tr("悬停任意卡槽可查看完整显存归属与进程详情", "Hover any accelerator slot to inspect full VRAM attribution"))}</span>
          </div>
          <div class="compute-ai-hosts-grid">
            ${aiHosts
              .map((h) => renderPveHostCard(h, resolved, { canManage: canManageHosts, computeClusterLayout: true }))
              .join("")}
          </div>
        </div>`
        : "";

    const cpuTierHtml =
      cpuHosts.length > 0
        ? `
        <div class="compute-host-tier">
          <div class="compute-host-tier-head">
            <h3 class="compute-host-tier-title">
              <span>${esc(tr(`通用与大内存 CPU 宿主机（${cpuHosts.length} 台）`, `General & High-Memory CPU Hosts (${cpuHosts.length})`))}</span>
            </h3>
            <span class="resource-id-sub">${esc(tr("面向生信管线、数据预处理与多核并行计算", "For bioinformatics pipelines, preprocessing, and multi-core jobs"))}</span>
          </div>
          <div class="compute-cpu-hosts-grid">
            ${cpuHosts
              .map((h) => renderPveHostCard(h, resolved, { canManage: canManageHosts, computeClusterLayout: true }))
              .join("")}
          </div>
        </div>`
        : "";

    return `
      <div class="compute-ops-stack">
        <section class="section-card" aria-label="${esc(tr("算力与存储宿主机负载", "Compute & Storage Host Vitals"))}">
          <div class="inv-header">
            <div>
              <h2>${esc(tr("算力与存储宿主机负载", "Compute & Storage Host Vitals"))}</h2>
              <p class="region-subtitle">${esc(tr("按 AI 加速节点与通用 CPU 节点分区平铺，清晰展示每张加速卡槽位状态、系统负载与本地暂存盘水位", "Grouped into AI accelerator hosts and general CPU hosts with per-slot GPU matrices, system load, and local scratch watermarks"))}</p>
            </div>
            ${hostBadge}
          </div>
          ${aiTierHtml}
          ${cpuTierHtml}
        </section>
        <section class="section-card" aria-label="${esc(tr("失联看门狗与 30 天心跳", "Heartbeat Watchdog & 30-Day History"))}">
          <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
            <h2 style="margin:0">${esc(tr("失联看门狗与 30 天心跳", "Heartbeat Watchdog & 30-Day History"))}</h2>
            ${deadmanStatusBadge}
          </div>
          <div class="compute-watchdog-grid">
            <div>
              <div class="bars-wrap" style="--bar-count:30">${barCells}</div>
              <div class="bars-legend">
                <span>${esc(tr("30 天前", "30d ago"))}</span>
                <span>${esc(tr(`连续 ${hi.staleThresholdMinutes} 分钟无心跳自动告警`, `Alerts automatically after ${hi.staleThresholdMinutes}m without heartbeat`))}</span>
                <span>${esc(tr("今天 (UTC)", "Today (UTC)"))}</span>
              </div>
            </div>
            <div class="home-details-stack">
              ${eventRows || `<div class="mini-item"><span>${esc(tr("近期无失联告警触发记录", "No recent stale heartbeat alerts triggered"))}</span></div>`}
            </div>
          </div>
        </section>
      </div>
    `;
  }

  let pveHostsHtml = "";
  if (displayHosts.length > 0) {
    pveHostsHtml = `
      <div class="collector-vitals" style="margin-top:0;padding-top:0;border-top:0">
        <div class="pve-hosts-grid">
          ${displayHosts.map((h) => renderPveHostCard(h, resolved, { canManage: canManageHosts })).join("")}
        </div>
      </div>`;
  } else if (snap.collector) {
    const collectorMemPct =
      snap.collector.memTotalMib > 0
        ? Math.round(((snap.collector.memTotalMib - snap.collector.memAvailMib) / snap.collector.memTotalMib) * 100)
        : 0;
    pveHostsHtml = `
      <div class="collector-vitals" style="margin-top:0;padding-top:0;border-top:0">
        <div class="collector-vitals-head">
          <strong>${esc(snap.collectorHost)}</strong>
          <span class="mono">${snap.collector.tempC ? `${snap.collector.tempC.toFixed(1)}°C · ` : ""}${esc(tr(`负载 ${snap.collector.load1.toFixed(2)} / ${snap.collector.load5.toFixed(2)} / ${snap.collector.load15.toFixed(2)}`, `Load ${snap.collector.load1.toFixed(2)} / ${snap.collector.load5.toFixed(2)} / ${snap.collector.load15.toFixed(2)}`))}</span>
        </div>
        <div class="collector-meters">
          <div class="collector-meter-item">
            <div class="collector-meter-label"><span>${esc(tr(`内存占用 (${collectorMemPct}%)`, `RAM Usage (${collectorMemPct}%)`))}</span><span class="mono">${Math.round(snap.collector.memTotalMib - snap.collector.memAvailMib)} / ${Math.round(snap.collector.memTotalMib)} MiB</span></div>
            <div class="budget-meter"><div class="budget-meter-fill ${collectorMemPct >= 88 ? "warn" : ""}" style="width:${collectorMemPct}%"></div></div>
          </div>
          <div class="collector-meter-item">
            <div class="collector-meter-label"><span>${esc(tr(`根分区占用 (${snap.collector.diskUsedPct.toFixed(1)}%)`, `Root Disk (${snap.collector.diskUsedPct.toFixed(1)}%)`))}</span><span class="mono">${snap.collector.diskUsedPct.toFixed(1)}%</span></div>
            <div class="budget-meter"><div class="budget-meter-fill ${snap.collector.diskUsedPct >= 85 ? "warn" : ""}" style="width:${Math.min(100, snap.collector.diskUsedPct)}%"></div></div>
          </div>
        </div>
      </div>`;
  } else {
    pveHostsHtml = `<p class="home-empty-hint">${tr(
      `采集节点 <code>${esc(snap.collectorHost)}</code> 在线，未上报虚拟化宿主机细分指标。`,
      `Collector <code>${esc(snap.collectorHost)}</code> is online without detailed hypervisor host vitals.`,
    )}</p>`;
  }

  return `
    <div class="home-ops-split">
      <section class="section-card">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
          <h2 style="margin:0">${esc(hi.sharedSpace ? tr("算力与存储宿主机负载", "Compute & Storage Host Vitals") : tr("虚拟化与采集宿主机健康", "Hypervisor & Collector Host Health"))}</h2>
          ${hostBadge}
        </div>
        ${pveHostsHtml}
      </section>
      <section class="section-card">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
          <h2 style="margin:0">${esc(tr("失联看门狗与 30 天心跳", "Heartbeat Watchdog & 30-Day History"))}</h2>
          ${deadmanStatusBadge}
        </div>
        <div class="bars-wrap" style="--bar-count:30">${barCells}</div>
        <div class="bars-legend">
          <span>${esc(tr("30 天前", "30d ago"))}</span>
          <span>${esc(tr(`连续 ${hi.staleThresholdMinutes} 分钟无心跳自动告警`, `Alerts automatically after ${hi.staleThresholdMinutes}m without heartbeat`))}</span>
          <span>${esc(tr("今天 (UTC)", "Today (UTC)"))}</span>
        </div>
        <div class="home-details-stack" style="margin-top:14px">
          ${eventRows || `<div class="mini-item"><span>${esc(tr("近期无失联告警触发记录", "No recent stale heartbeat alerts triggered"))}</span></div>`}
        </div>
      </section>
    </div>
  `;
}
