import type {
  HealthState,
  HomeInfraDomainStatus,
  HomeInfraGpuVital,
  HomeInfraPveHostVitals,
  HomeInfraUserHostUsage,
  HomeInfraSiteDevice,
  HomeInfraStorageVolume,
  HomeInfraStoredSnapshot,
  HomeInfraUserResourceUsage,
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
import { compactStorageVolumeLabel, localizeDynamicText, tr } from "../shared/i18n.ts";
import { deviceStatusToHealth, isGatewayDevice, nodeMetricsFromRecord, unifiStatusZh } from "./layout.ts";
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
  UserResourceSortBy,
} from "./types.ts";

const DEMO_PREVIEW_MARKER = "\u793a\u4f8b\u9884\u89c8";
const ROOT_VOLUME_CN = "\u7cfb\u7edf\u6839\u76d8";
const MASKED_IP_CN = "\u5df2\u9690\u85cf";
const GENERIC_SVC_OWNERS = new Set(["\u516c\u5171\u63a8\u7406\u7f51\u5173", "\u516c\u5171\u63a8\u7406\u670d\u52a1"]);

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
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;margin-bottom:14px">
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:13px">${esc(tr("空间可见范围与查看者脱敏策略", "Visibility Scope & Viewer Privacy Policy"))}</strong>
            <span class="badge badge-neutral mono">/spaces/${esc(shared.slug)}</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <input type="text" id="shared-space-name-input" value="${esc(shared.name)}" placeholder="${esc(tr("共享大屏名称（如：课题组计算资源）", "Shared dashboard name (e.g. Lab Compute Pool)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px" />
            <select id="shared-space-visibility-select" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px">
              <option value="internal_members" ${shared.visibilityMode === "internal_members" ? "selected" : ""}>${esc(tr("内部成员自动只读可见（推荐）", "Internal members read-only (Recommended)"))}</option>
              <option value="members_only" ${shared.visibilityMode === "members_only" ? "selected" : ""}>${esc(tr("仅右侧名单内成员可见", "Listed members only"))}</option>
              <option value="all_authenticated" ${shared.visibilityMode === "all_authenticated" ? "selected" : ""}>${esc(tr("全部登录用户只读可见", "All signed-in users read-only"))}</option>
            </select>
          </div>
          <input type="text" id="shared-space-desc-input" value="${esc(shared.description)}" placeholder="${esc(tr("大屏副标题说明（如：实验室 GPU 工作站、推理节点与共享数据集 NAS 实时负载）", "Subtitle (e.g. Lab GPU workstations, inference nodes, and shared NAS load)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px" />
          <input type="text" id="shared-space-domains-input" value="${esc(shared.viewerDomains.join(", "))}" placeholder="${esc(tr("额外自动放行只读查看的邮箱后缀（可选，逗号分隔，如 lab.example.org）", "Additional allowed viewer email domains (optional, comma-separated)"))}" class="mono" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12px" />
          <label class="check-field" style="font-size:12px;margin:2px 0">
            <input type="checkbox" id="shared-space-hide-ip-checkbox" ${shared.hideIpForViewers ? "checked" : ""} />
            ${esc(tr("对普通查看成员隐藏节点内网 IP（若需组内同学查看空闲机器内网 IP 连 SSH 可取消勾选）", "Mask LAN IPs for read-only viewers (uncheck so team members can see idle node IPs for SSH)"))}
          </label>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <button type="button" id="save-shared-space-settings-btn" class="btn btn-sm btn-primary">${esc(tr("保存范围与脱敏设置", "Save Visibility & Privacy"))}</button>
            ${shared.canDelete ? `<button type="button" id="delete-shared-space-btn" class="btn btn-sm" style="color:var(--bad)">${esc(tr("删除此共享大屏", "Delete Shared Space"))}</button>` : ""}
          </div>
        </div>
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:13px">${esc(tr("空间管理员（Admin）与指定查看成员（Viewer）", "Space Admins & Explicit Viewers"))}</strong>
            <span class="badge badge-neutral">${esc(tr(`${(shared.members ?? []).length} 人在列`, `${(shared.members ?? []).length} listed`))}</span>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted)">${esc(tr("支持粘贴个人邮箱（逗号或空格分隔）补充不在企业域名内的课题组成员，或单独指定 1–2 位负责维护探针的协管员：", "Add external collaborators by email (comma- or space-separated) or grant co-admin access for probe maintenance:"))}</p>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <input type="text" id="shared-space-member-emails-input" placeholder="${esc(tr("输入邮箱（支持逗号分隔批量添加）", "Enter email(s), comma-separated"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);flex:1;min-width:170px;font-size:12.5px" />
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
                    <div style="min-width:0;flex:1">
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
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;margin-bottom:14px">
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:13px">${esc(tr("接入方式一（零安装）：网页直配云端定时探活", "Option 1 (Zero-Install): Cloud HTTP Availability Probes"))}</strong>
            <span class="badge badge-ok">${esc(tr("免服务器", "Agentless"))}</span>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted)">${esc(tr("无需部署脚本或签发 Token。每行填入一个公网可达的 HTTP/HTTPS 地址，由云端每 5 分钟自动加密巡检并绘图：", "No agent or token required. Enter one public HTTP/HTTPS endpoint per line for automated 5-minute encrypted probing:"))}</p>
          <input type="text" id="cloud-targets-site-name" value="${esc(savedSiteName)}" placeholder="${esc(shared ? tr("站点组名称（如：课题组公网推理端点）", "Group name (e.g. Lab Public Endpoints)") : tr("私人空间名称（如：我的实验与个人服务）", "Space name (e.g. Personal Services)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12.5px" />
          <textarea id="cloud-targets-textarea" rows="4" placeholder="${esc(placeholderTargets)}" class="mono" style="padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);font-size:12px;resize:vertical">${esc(savedTargetsLines)}</textarea>
          <div>
            <button type="button" id="save-cloud-targets-btn" class="btn btn-sm btn-primary">${esc(tr("保存并立即探测", "Save & Probe Now"))}</button>
          </div>
        </div>
        <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:13px">${esc(tr("接入方式二（内网 GPU 算力机 / NAS）：单文件零依赖探针", "Option 2 (LAN GPU Nodes / NAS): Zero-Dependency Single-File Probe"))}</strong>
            <a class="btn btn-sm" href="${esc(probeDownloadHref)}" download="private-probe.py">${esc(tr("下载 private-probe.py", "Download private-probe.py"))}</a>
          </div>
          <p style="margin:0;font-size:12px;color:var(--text-muted)">${tr(
            `适合无公网入站端口的共享 Linux GPU 工作站（普通账号免 <code>sudo</code>）、Mac Studio、PVE 或 NAS：签发下方 <code>opls_</code> 令牌后运行 <code>python3 private-probe.py --install --url ${esc(origin)} --token &lt;TOKEN&gt;</code>（可在 <code>private-probe.env</code> 配置 <code>PROBE_NODES</code> 一并汇总同网段多台算力机）：`,
            `Ideal for firewalled Linux GPU workstations (runs unprivileged without <code>sudo</code>), Mac Studio, Proxmox VE, or NAS: issue an <code>opls_</code> token below and run <code>python3 private-probe.py --install --url ${esc(origin)} --token &lt;TOKEN&gt;</code>:`,
          )}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input type="text" id="new-tenant-token-label" placeholder="${esc(shared ? tr("算力节点备注（如 gpu-4090-01、lab-nas）", "Node label (e.g. gpu-4090-01, lab-nas)") : tr("节点备注（如 home-mac 或 nas）", "Node label (e.g. home-mac or nas)"))}" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text-primary);flex:1;min-width:180px;font-size:12.5px" />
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
  -d '{"collectorHost":"gpu-node-01","collectedAt":"2026-12-11T00:00:00Z","localNodes":[],"sites":[],"backups":[]}'</pre>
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
  const homeSite = snap.sites.find((s) => !s.managedFriend && s.name.toLowerCase().includes("home")) ?? snap.sites[0];
  const primaryHomeLabel = resolved.resolveSiteDisplayName(homeSite?.name ?? "home");

  const localRows: InventoryRow[] = [];
  for (const n of snap.localNodes) {
    const canon = resolveLocalNodeCanonical(n.id, n.name, n.category, resolved);
    const metricText = nodeMetricsFromRecord(n.metrics)
      .slice(0, 3)
      .map((m) => `${m.label}: ${m.value}`)
      .join(" · ");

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
      statusText: n.ok
        ? typeof n.latencyMs === "number"
          ? tr(`在线 · ${n.latencyMs}ms`, `Online · ${n.latencyMs}ms`)
          : tr("在线", "Online")
        : tr("异常", "Fault"),
      summary: metricText || n.summary,
      targetTab: "home",
      targetNodeId: n.id,
      managedFriend: false,
    });
  }

  const siteRows: InventoryRow[] = [];
  for (const site of snap.sites) {
    const isHome = !site.managedFriend && site.name.toLowerCase().includes("home");
    const friend = Boolean(site.managedFriend);
    const siteZh = resolved.resolveSiteDisplayName(site.name);
    for (const dev of site.devices) {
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
                <span class="status-dot status-${esc(r.state)}"></span>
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
            <td data-label="${esc(tr("状态", "Status"))}"><span class="badge ${r.managedFriend ? "badge-neutral" : badgeClassForState(r.state)}">${esc(r.statusText)}</span></td>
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

export function fmtStorageGib(gib: number): string {
  if (!Number.isFinite(gib) || gib < 0) return "--";
  if (gib >= 1024) return `${(gib / 1024).toFixed(2)} TiB`;
  if (gib >= 100) return `${gib.toFixed(0)} GiB`;
  return `${gib.toFixed(1)} GiB`;
}

function stripRedundantHostPrefix(rawLabel: string, hostName?: string): string {
  const s = (rawLabel ?? "").trim();
  if (!hostName) return s;
  if (s.startsWith(`${hostName}:`)) {
    return s.slice(hostName.length + 1).trim() || s;
  }
  if (s.startsWith(`${hostName} `)) {
    return s.slice(hostName.length + 1).trim() || s;
  }
  return s;
}

function formatScratchVolChipLabel(vol: HomeInfraStorageVolume): string {
  const baseLabel = vol.shortTitle || vol.label || vol.id;
  const cleanInner = localizeDynamicText(stripRedundantHostPrefix(baseLabel, vol.hostName));
  return vol.hostName ? `${vol.hostName}:${cleanInner}` : cleanInner;
}

function resolveSnapshotHosts(snap: HomeInfraStoredSnapshot): HomeInfraPveHostVitals[] {
  return Array.isArray(snap.nodes) && snap.nodes.length > 0
    ? snap.nodes
    : Array.isArray(snap.pveHosts)
      ? snap.pveHosts
      : [];
}

function classifyGpuCardState(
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
  if (util < 15 && vpct < 15) return "free";
  if (util <= 5 && (vpct >= 15 || vu >= 2048)) return "hold";
  return "active";
}

function extractGpuCardOwners(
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
      const parsed = parseOwnerToken(raw);
      return {
        userKey: parsed.user.toLowerCase(),
        label: parsed.user,
        gib: parsed.gib || fallbackVramMib / 1024,
      };
    });
  }
  return [];
}

function resolveUserUsageOnHost(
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
  if (u.activeHosts.some((ah) => keySet.has(ah))) {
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

function renderDomainStalenessBadge(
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

function parseOwnerToken(raw: string): { user: string; gib: number } {
  const m = /^([^\s(]+)(?:\s*\(([\d.]+)G\))?/.exec(raw.trim());
  if (!m) return { user: raw.trim(), gib: 0 };
  return { user: m[1]!, gib: m[2] ? Number(m[2]) || 0 : 0 };
}

export function renderClusterServicesStrip(
  snap: HomeInfraStoredSnapshot,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const svcNodes = (snap.localNodes ?? []).filter((n) => n.category === "service");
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
      const specsHtml =
        specsToShow.length > 0
          ? `<div class="cluster-service-specs">${specsToShow
              .map(
                (m) =>
                  `<div class="cluster-service-spec-row"><span class="cluster-service-spec-k">${esc(m.label)}</span><strong class="cluster-service-spec-v mono">${esc(m.value)}</strong></div>`,
              )
              .join("")}</div>`
          : "";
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
        : Math.max(0, h.load1);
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
        const primaryKey = keys[0] || u.user.trim().toLowerCase();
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
        ? `<strong>${esc(tr(`常驻服务 (${discrete.length} 卡)`, `Service (${discrete.length} GPUs)`))}</strong><div class="resource-id-sub mono">${esc(tr(`均载 ${avgUtil.toFixed(0)}% · 显存 ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`, `Avg ${avgUtil.toFixed(0)}% · VRAM ${(usedVramMib / 1024).toFixed(0)}/${(totalVramMib / 1024).toFixed(0)} GiB`))}</div>`
        : discrete.length > 0
          ? `<strong>${esc(tr(`空闲 ${freeCards} / ${discrete.length} 卡`, `${freeCards} / ${discrete.length} Free`))}</strong><div class="resource-id-sub mono">${esc(tr(`余 ${(freeVramMib / 1024).toFixed(1)} / ${(totalVramMib / 1024).toFixed(0)} GiB 显存`, `${(freeVramMib / 1024).toFixed(1)} / ${(totalVramMib / 1024).toFixed(0)} GiB VRAM free`))}</div>`
          : appleGpu && typeof appleGpu.vramTotalMib === "number" && typeof appleGpu.vramUsedMib === "number"
            ? `<span>${esc(tr(`统一内存余 ${Math.max(0, (appleGpu.vramTotalMib - appleGpu.vramUsedMib) / 1024).toFixed(0)} GiB`, `${Math.max(0, (appleGpu.vramTotalMib - appleGpu.vramUsedMib) / 1024).toFixed(0)} GiB Unified Free`))}</span>`
            : `<span style="color:var(--text-muted)">${esc(tr("纯 CPU 节点", "CPU Only"))}</span>`;

    const cpuFreeCell =
      totalCores > 0
        ? `<strong>${esc(tr(`余 ~${freeCores} / ${totalCores} 核`, `~${freeCores} / ${totalCores} Cores Free`))}</strong><div class="resource-id-sub mono">${esc(tr(`余 ${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB 内存`, `${freeMemGib.toFixed(0)} / ${totalMemGib.toFixed(0)} GiB RAM free`))}</div>`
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

export function renderStoragePoolsSection(
  snap: HomeInfraStoredSnapshot,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const rawVols: HomeInfraStorageVolume[] =
    Array.isArray(snap.storageVolumes) && snap.storageVolumes.length > 0
      ? snap.storageVolumes
      : resolveSnapshotHosts(snap).flatMap((h) =>
          (h.storageVolumes ?? []).map((v) => ({ ...v, hostName: v.hostName ?? h.hostName })),
        );
  if (rawVols.length === 0) return "";

  const dedup = new Map<string, HomeInfraStorageVolume>();
  rawVols.forEach((v, idx) => {
    if (!v || v.totalGib <= 0) return;
    const key = v.sharedKey ? `shared:${v.sharedKey}` : `local:${v.hostName ?? ""}:${v.id || idx}`;
    if (!dedup.has(key)) {
      dedup.set(key, v);
    }
  });

  const poolVols: HomeInfraStorageVolume[] = [];
  const scratchVols: HomeInfraStorageVolume[] = [];
  for (const v of dedup.values()) {
    const isTieredPool = Boolean(v.sharedKey) || Boolean(v.poolRole && v.poolRole !== "local_scratch");
    if (isTieredPool) {
      poolVols.push(v);
    } else if (v.mount !== "/" && (v.label || v.shortTitle) !== ROOT_VOLUME_CN) {
      scratchVols.push(v);
    }
  }

  const highScratch = scratchVols
    .filter((v) => v.usedPct >= 85)
    .sort((a, b) => b.usedPct - a.usedPct);

  if (poolVols.length === 0 && highScratch.length === 0) {
    return "";
  }
  if (!opts.isSharedCompute && poolVols.every((v) => !v.poolRole) && highScratch.length === 0) {
    return "";
  }

  const roleRank = (v: HomeInfraStorageVolume): number => {
    if (v.poolRole === "ai_primary") return 1;
    if (v.poolRole === "bio_active") return 2;
    if (v.poolRole === "cold_archive" || v.readOnly) return 4;
    return 3;
  };
  poolVols.sort((a, b) => roleRank(a) - roleRank(b) || b.totalGib - a.totalGib);

  const renderPoolCard = (v: HomeInfraStorageVolume): string => {
    const freeGib = Math.max(0, v.totalGib - v.usedGib);
    const isReadOnly = Boolean(v.readOnly || v.poolRole === "cold_archive");
    const isHighActive = !isReadOnly && (v.poolRole === "bio_active" || v.usedPct >= 85);
    const cardToneCls = v.poolRole === "ai_primary" ? "is-primary" : isHighActive ? "is-restricted" : "";

    const hasStructuredTitle = Boolean(v.fullTitle || v.shortTitle || typeof v.healthTag === "string");
    const rawLabel = v.fullTitle || v.shortTitle || v.label || v.id;
    const healthBracketMatch = hasStructuredTitle ? null : /^(.*?)\s*\[([^\]]+)\]\s*$/.exec(rawLabel);
    const cleanTitle = localizeDynamicText(
      hasStructuredTitle ? rawLabel : healthBracketMatch ? healthBracketMatch[1]!.trim() : rawLabel,
    );
    const healthAlertTag = hasStructuredTitle
      ? (v.healthTag ?? "").trim()
      : healthBracketMatch
        ? healthBracketMatch[2]!.trim()
        : "";

    const roleBadgeHtml =
      v.poolRole === "ai_primary"
        ? `<span class="badge badge-ok">${esc(tr("AI 主池 · 推荐写入", "AI Primary · Write Recommended"))}</span>`
        : isReadOnly
          ? `<span class="badge badge-neutral">${esc(tr("只读冷归档", "Read-Only Cold Archive"))}</span>`
          : isHighActive
            ? `<span class="badge badge-warn">${esc(tr("活跃池 · 高水位限写", "Active Pool · High-Watermark Restricted"))}</span>`
            : `<span class="badge badge-ok">${esc(tr("共享读写池", "Shared Read/Write"))}</span>`;

    const freeHeadline = isReadOnly
      ? tr(`归档余量 ${fmtStorageGib(freeGib)}`, `Archive Free ${fmtStorageGib(freeGib)}`)
      : tr(`可写余量 ${fmtStorageGib(freeGib)}`, `Writable Free ${fmtStorageGib(freeGib)}`);

    const defaultGuidance = isReadOnly
      ? tr("全网只读挂载归档卷，新数据请联系管理员统一归档入库", "Cluster-wide read-only archive; coordinate with admins for archival ingest")
      : isHighActive
        ? tr("容量接近上限，仅限在研活跃中间文件，大体积数据请写主工作池", "High watermark; active intermediate files only—write bulk datasets to primary pool")
        : tr("多节点共享数据池，适合存放共享数据集与训练权重", "Shared multi-node dataset pool for datasets and model checkpoints");

    const guidanceText = v.guidance ? localizeDynamicText(v.guidance) : defaultGuidance;
    const meterWarn = (!isReadOnly && v.usedPct >= 85) || v.usedPct >= 95 || Boolean(healthAlertTag);

    return `
      <article class="storage-pool-card ${cardToneCls}">
        <div class="storage-pool-head">
          <div style="min-width:0">
            <strong>${esc(cleanTitle)}</strong>
            <div class="resource-id-sub mono" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span>${esc(v.mount)}</span>
              ${healthAlertTag ? `<span class="badge badge-warn mono">${esc(healthAlertTag)}</span>` : ""}
            </div>
          </div>
          ${roleBadgeHtml}
        </div>
        <div class="storage-pool-free tabular">${esc(freeHeadline)}</div>
        <div class="collector-meter-label mono" style="margin-bottom:2px">
          <span>${esc(tr(`已用 ${fmtStorageGib(v.usedGib)} / ${fmtStorageGib(v.totalGib)}`, `Used ${fmtStorageGib(v.usedGib)} / ${fmtStorageGib(v.totalGib)}`))}</span>
          <span>${v.usedPct.toFixed(1)}%</span>
        </div>
        <div class="budget-meter"><div class="budget-meter-fill ${meterWarn ? "warn" : ""}" style="width:${Math.min(100, v.usedPct)}%"></div></div>
        <div class="storage-pool-guidance">${esc(guidanceText)}</div>
      </article>
    `;
  };

  const writablePools = poolVols.filter((v) => !v.readOnly && v.poolRole !== "cold_archive");
  const archivePools = poolVols.filter((v) => Boolean(v.readOnly || v.poolRole === "cold_archive"));

  let poolsLayoutHtml = "";
  if (writablePools.length === 2 && archivePools.length === 3) {
    poolsLayoutHtml = `
      <div class="storage-pools-stack">
        <div class="storage-pools-grid-writable">${writablePools.map(renderPoolCard).join("")}</div>
        <div class="storage-pools-grid-archive">${archivePools.map(renderPoolCard).join("")}</div>
      </div>`;
  } else if (poolVols.length > 0) {
    poolsLayoutHtml = `<div class="storage-pools-grid">${poolVols.map(renderPoolCard).join("")}</div>`;
  }

  const scratchStripHtml =
    highScratch.length > 0
      ? `
      <div class="scratch-alert-strip" role="status">
        <span class="badge badge-warn">${esc(tr(`本地暂存盘高水位预警 (${highScratch.length})`, `Local Scratch High-Watermark (${highScratch.length})`))}</span>
        ${highScratch
          .map((v) => {
            const freeGib = Math.max(0, v.totalGib - v.usedGib);
            return `<span class="badge badge-neutral mono">${esc(`${formatScratchVolChipLabel(v)} · ${v.usedPct.toFixed(0)}% (`)}${esc(tr(`余 ${fmtStorageGib(freeGib)}`, `${fmtStorageGib(freeGib)} free`))})</span>`;
          })
          .join("")}
        <span style="color:var(--text-muted)">${esc(tr("请及时将冷 Checkpoint 与结题中间文件迁入主工作池，避免满盘中断训练任务", "Migrate cold checkpoints and finished intermediates to primary storage to prevent disk-full job crashes"))}</span>
      </div>`
      : "";

  const writableFreeTotalGib = writablePools.reduce((s, v) => s + Math.max(0, v.totalGib - v.usedGib), 0);

  return `
    <section class="section-card" aria-label="${esc(tr("分层存储池准入指引与本地暂存盘水位", "Tiered Storage Admission Guidance & Local Scratch Watermarks"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("分层存储池准入指引与容量余量", "Tiered Storage Pools & Write Guidance"))}</h2>
          <p class="region-subtitle">${esc(tr("明确展示各存储池当前可写余量与数据落盘准入策略（新数据集写哪里、高水位池限写什么、只读归档挂载点）", "Displays remaining writable capacity and data placement rules across active workspace pools and read-only cold archives"))}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${renderDomainStalenessBadge(snap.domains?.storage, "存储", "Storage")}${
          writableFreeTotalGib > 0
            ? `<span class="badge badge-ok">${esc(tr(`共享池可写余量 ${fmtStorageGib(writableFreeTotalGib)}`, `${fmtStorageGib(writableFreeTotalGib)} Writable Shared Free`))}</span>`
            : ""
        }</div>
      </div>
      ${poolsLayoutHtml}
      ${scratchStripHtml}
    </section>
  `;
}

export function renderUserResourcesSection(
  snap: HomeInfraStoredSnapshot,
  state: HomeInfraPageState,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const users: HomeInfraUserResourceUsage[] = Array.isArray(snap.userResources) ? snap.userResources : [];
  if (users.length === 0) {
    if (!opts.isSharedCompute) return "";
    return `
      <section class="section-card" aria-label="${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
          <div>
            <h2 style="margin:0">${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}</h2>
            <p class="region-subtitle" style="margin:3px 0 0">${esc(tr("按用户账号跨节点汇总 AI 加速卡/显存、CPU 核数/内存与各存储卷目录占用（共享 NFS 目录自动去重）", "Aggregates AI accelerators/VRAM, CPU cores/RAM, and volume usage per user across nodes (shared NFS deduplicated)"))}</p>
          </div>
          <span class="badge badge-neutral">${esc(tr("待探针上报用户明细", "Awaiting Per-User Metrics"))}</span>
        </div>
        <p class="home-empty-hint">${tr(
          "在实验室 Linux / macOS 算力服务器部署 <code>private-probe.py</code>（v1.2+）后，系统将自动采集各用户的进程 CPU/内存、AI 卡显存 PID 归属与用户目录存储占用，并在此实时汇总排序。",
          "Deploy <code>private-probe.py</code> (v1.2+) on Linux or macOS compute servers to automatically attribute process CPU/RAM, GPU VRAM PIDs, and directory storage per user.",
        )}</p>
      </section>
    `;
  }

  const sortBy: UserResourceSortBy = state.userSortBy ?? "ai";
  const sorted = [...users].sort((a, b) => {
    if (sortBy === "cpu") {
      return (
        b.cpuCoresUsed - a.cpuCoresUsed ||
        b.memUsedGib - a.memUsedGib ||
        b.aiVramUsedGib - a.aiVramUsedGib ||
        (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0)
      );
    }
    if (sortBy === "storage") {
      return (
        (b.storageUsedGib ?? -1) - (a.storageUsedGib ?? -1) ||
        b.aiVramUsedGib - a.aiVramUsedGib ||
        b.cpuCoresUsed - a.cpuCoresUsed
      );
    }
    return (
      b.aiVramUsedGib - a.aiVramUsedGib ||
      b.aiCardCount - a.aiCardCount ||
      b.cpuCoresUsed - a.cpuCoresUsed ||
      (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0)
    );
  });

  const maxVram = Math.max(1, ...users.map((u) => u.aiVramUsedGib));
  const maxCpu = Math.max(1, ...users.map((u) => u.cpuCoresUsed));
  const maxStorage = Math.max(1, ...users.map((u) => u.storageUsedGib ?? 0));
  const trackedStorageUsers = users.filter((u) => typeof u.storageUsedGib === "number" && u.storageUsedGib > 0).length;

  const sortPills: Array<{ id: UserResourceSortBy; label: string }> = [
    { id: "ai", label: tr("按 AI 显存", "By VRAM") },
    { id: "cpu", label: tr("按 CPU 核数", "By CPU Cores") },
    { id: "storage", label: tr("按存储空间", "By Storage") },
  ];

  const DEFAULT_VISIBLE_LIMIT = 16;
  const canCollapseList = sorted.length > 18;
  const visibleRows = canCollapseList && !state.showAllUsers ? sorted.slice(0, DEFAULT_VISIBLE_LIMIT) : sorted;

  const rowsHtml = visibleRows
    .map((u) => {
      const hasAi = u.aiCardCount > 0 || u.aiVramUsedGib > 0;
      const hasCpu = u.cpuCoresUsed >= 0.05 || u.memUsedGib >= 0.2;
      const hasPositiveStorage = typeof u.storageUsedGib === "number" && u.storageUsedGib > 0;
      const isZeroScannedStorage = u.storageUsedGib === 0;
      const vramBarPct = hasAi ? Math.max(4, Math.min(100, Math.round((u.aiVramUsedGib / maxVram) * 100))) : 0;
      const cpuBarPct = hasCpu ? Math.max(4, Math.min(100, Math.round((u.cpuCoresUsed / maxCpu) * 100))) : 0;
      const storageBarPct = hasPositiveStorage
        ? Math.max(4, Math.min(100, Math.round(((u.storageUsedGib ?? 0) / maxStorage) * 100)))
        : 0;

      const breakdownItems = Array.isArray(u.storageBreakdown) ? u.storageBreakdown : [];
      const shownBreakdown = breakdownItems.slice(0, 3);
      const hiddenBreakdown = breakdownItems.slice(3);
      const hiddenTooltip = hiddenBreakdown
        .map((item) => `${compactStorageVolumeLabel(item.label)} ${fmtStorageGib(item.usedGib)}`)
        .join(" · ");
      const breakdownPillsHtml =
        shownBreakdown.length > 0
          ? `<div class="user-vol-pills">${shownBreakdown
              .map(
                (item) =>
                  `<span class="user-vol-pill mono" title="${esc(localizeDynamicText(item.label))}"><span>${esc(compactStorageVolumeLabel(item.label))}</span><strong>${esc(fmtStorageGib(item.usedGib))}</strong></span>`,
              )
              .join("")}${
              hiddenBreakdown.length > 0
                ? `<span class="user-vol-pill mono" title="${esc(hiddenTooltip)}">+${hiddenBreakdown.length}</span>`
                : ""
            }</div>`
          : "";

      const hostsHtml =
        u.activeHosts && u.activeHosts.length > 0
          ? `<div class="coord-chip-list">${u.activeHosts
              .map((h) => `<span class="badge badge-ok mono">${esc(h)}</span>`)
              .join("")}</div>`
          : `<span class="badge badge-neutral">${esc(tr("算力空闲 · 仅占存储", "Compute Idle · Storage Only"))}</span>`;

      const storageCellHtml = hasPositiveStorage
        ? `<div class="mono"><strong>${esc(fmtStorageGib(u.storageUsedGib!))}</strong></div>
           ${breakdownPillsHtml}
           <div class="budget-meter" style="margin-top:5px;height:5px"><div class="budget-meter-fill" style="width:${storageBarPct}%"></div></div>`
        : isZeroScannedStorage
          ? `<span class="user-storage-zero mono">${esc(tr("< 0.1 GiB · 无独立占盘", "< 0.1 GiB"))}</span>`
          : `<span style="color:var(--text-muted)">${esc(tr("待统计", "Pending"))}</span>`;

      return `
        <tr>
          <th scope="row">
            <div class="inv-name-cell">
              <span class="status-dot status-${hasAi || hasCpu ? "operational" : "unknown"}"></span>
              <div style="min-width:0">
                <div class="inv-name-line">
                  <strong class="mono">${esc(localizeDynamicText(u.user))}</strong>
                  ${u.topCommand ? `<span class="inv-kind-pill inv-kind-vm mono">${esc(u.topCommand)}</span>` : ""}
                </div>
                <div class="resource-id-sub mono">${esc(u.procCount > 0 ? tr(`${u.procCount} 个活跃计算进程`, `${u.procCount} active compute proc(s)`) : tr("当前无活跃计算进程", "No active compute processes"))}</div>
              </div>
            </div>
          </th>
          <td data-label="${esc(tr("AI 算力与显存", "AI & VRAM"))}" class="mono coord-metric-col">
            ${
              hasAi
                ? `<div><strong>${esc(tr(`${u.aiCardCount} 卡`, `${u.aiCardCount} GPU`))}</strong> · ${esc(tr(`${u.aiVramUsedGib.toFixed(1)} GiB 显存`, `${u.aiVramUsedGib.toFixed(1)} GiB VRAM`))}</div>
                   <div class="budget-meter" style="margin-top:4px;height:5px"><div class="budget-meter-fill" style="width:${vramBarPct}%"></div></div>`
                : `<span style="color:var(--text-muted)">${esc(tr("0 卡", "0 GPU"))}</span>`
            }
          </td>
          <td data-label="${esc(tr("CPU 与内存", "CPU & RAM"))}" class="mono coord-metric-col">
            ${
              hasCpu
                ? `<div><strong>${esc(tr(`${u.cpuCoresUsed.toFixed(1)} 核`, `${u.cpuCoresUsed.toFixed(1)} Cores`))}</strong> · ${esc(tr(`${u.memUsedGib.toFixed(1)} GiB 内存`, `${u.memUsedGib.toFixed(1)} GiB RAM`))}</div>
                   <div class="budget-meter" style="margin-top:4px;height:5px"><div class="budget-meter-fill" style="width:${cpuBarPct}%"></div></div>`
                : `<span style="color:var(--text-muted)">${esc(tr("空闲", "Idle"))}</span>`
            }
          </td>
          <td data-label="${esc(tr("存储占用", "Storage"))}">${storageCellHtml}</td>
          <td data-label="${esc(tr("在跑节点", "Active Nodes"))}">${hostsHtml}</td>
        </tr>
      `;
    })
    .join("");

  const expandFooterHtml = canCollapseList
    ? `<div class="user-ledger-footer">
        <button type="button" class="btn btn-sm" data-toggle-all-users="1">${esc(
          state.showAllUsers
            ? tr(`收起至前 ${DEFAULT_VISIBLE_LIMIT} 位成员 ▴`, `Collapse to top ${DEFAULT_VISIBLE_LIMIT} members ▴`)
            : tr(`展开全部 ${sorted.length} 位在册成员（含休眠占盘台账）▾`, `Show all ${sorted.length} tracked members (incl. dormant storage) ▾`),
        )}</button>
      </div>`
    : "";

  return `
    <section class="section-card" aria-label="${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}</h2>
          <p class="region-subtitle">${esc(tr("跨节点实时汇总每位用户的 AI 加速卡与显存、CPU 核数与内存、以及共享/本地存储空间占用（共享卷自动去重）", "Live cross-node summary of each user's GPU & VRAM, CPU cores & RAM, and shared/local volume consumption (deduplicated)"))}</p>
        </div>
        <div class="inv-controls">
          ${trackedStorageUsers > 0 ? `<span class="badge badge-neutral">${esc(tr(`已归因存储 ${trackedStorageUsers} 人`, `${trackedStorageUsers} storage-attributed`))}</span>` : ""}
          <div class="inv-filters" role="group" aria-label="${esc(tr("用户资源排序维度", "Sort user resources by"))}">
            ${sortPills
              .map(
                (p) =>
                  `<button type="button" class="btn btn-sm ${sortBy === p.id ? "btn-toggle-active" : ""}" data-user-sort="${p.id}">${esc(p.label)}</button>`,
              )
              .join("")}
          </div>
        </div>
      </div>
      <div class="table-wrapper" tabindex="0">
        <table class="billing-table home-inventory-table">
          <thead>
            <tr>
              <th>${esc(tr("用户账号与主进程", "User & Top Command"))}</th>
              <th>${esc(tr("AI 算力与显存占用", "AI Accelerators & VRAM"))}</th>
              <th>${esc(tr("CPU 核数与内存占用", "CPU Cores & RAM"))}</th>
              <th>${esc(tr("存储空间占用（分卷明细）", "Storage Usage (Per Volume)"))}</th>
              <th>${esc(tr("当前在跑节点", "Active Hosts"))}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      ${expandFooterHtml}
    </section>
  `;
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

  const statBits = [
    typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0
      ? tr(`${host.cpuCoresTotal} 核`, `${host.cpuCoresTotal} Cores`)
      : null,
    typeof host.cpuPct === "number" ? `CPU ${host.cpuPct.toFixed(1)}%` : null,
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
      const vpct = vt > 0 ? (vu / vt) * 100 : 0;
      usedVramMib += vu;
      totalVramMib += vt;
      utilSum += util;
      if (!isInferenceService) {
        if (util < 15 && vpct < 15) freeCount += 1;
        else if (util <= 5 && (vpct >= 15 || vu >= 2048)) holdCount += 1;
      }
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
        ].filter(Boolean);

        const fullTooltip = [
          `${cardPrefix} · ${g.name}`,
          metricBits.join(" · "),
          !isInferenceService && Array.isArray(g.owners) && g.owners.length > 0
            ? `${tr("占用", "Owner")}: ${g.owners.map((o) => localizeDynamicText(o)).join(", ")}`
            : tagText,
        ].join(" | ");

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

  const cpuPctNum = typeof host.cpuPct === "number" ? Math.max(0, Math.min(100, host.cpuPct)) : null;
  const cpuMeterHtml =
    opts.computeClusterLayout && cpuPctNum !== null
      ? `<div class="collector-meter-item">
          <div class="collector-meter-label"><span>${esc(tr("CPU 负载", "CPU Load"))}</span><span class="mono">${esc(typeof host.cpuCoresTotal === "number" && host.cpuCoresTotal > 0 ? `${host.load1.toFixed(1)} / ${host.cpuCoresTotal}c (${cpuPctNum.toFixed(0)}%)` : `${cpuPctNum.toFixed(1)}%`)}</span></div>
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

  const showCardSsh = Boolean(
    opts.computeClusterLayout && host.sshCommand && host.ip !== MASKED_IP_CN && host.ok,
  );
  const cardSshBtn = showCardSsh
    ? `<button type="button" class="btn-copy-ssh mono" data-copy-text="${esc(host.sshCommand!)}" title="${esc(tr("一键复制 SSH 登录命令", "Copy SSH login command"))}">${esc(host.sshCommand!)}</button>`
    : "";

  return `
    <div class="pve-host-card" data-jump-tab="home" data-jump-node="${esc(host.nodeId)}" tabindex="0" role="button">
      <div class="pve-host-card-head">
        <div>
          <div class="pve-host-title-row">
            <span class="status-dot status-${esc(host.state)}"></span>
            <strong>${esc(localizeDynamicText(canonHost.name))}</strong>
            ${host.roleLabel ? `<span class="badge ${isInferenceService ? "inv-kind-service" : "badge-neutral"}">${esc(localizeDynamicText(host.roleLabel))}</span>` : host.isCollector ? `<span class="badge badge-neutral">${esc(tr("主采集节点", "Primary Collector"))}</span>` : ""}
          </div>
          <div class="pve-host-sub-row">
            <span class="resource-id-sub mono">${esc(idSegments.join(" · "))}</span>
            ${cardSshBtn}
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;flex-shrink:0">
          ${removeCollectorBtn}
          <span class="badge ${badgeClassForState(host.state)}">${esc(infraStateLabel(host.state))}</span>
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
  const isComputeCluster =
    snap.sites[0]?.model === "Shared Compute Cluster" ||
    resolveSnapshotHosts(snap).some((h) => (h.gpus?.length ?? 0) > 0);
  const rightMetaLabel = isComputeCluster
    ? tr("集群快照与冷备校验", "Cluster Snapshot & Archive Check")
    : `${resolved.home.unas.defaultName} · NFS / Snapshot`;
  const backupsOk = snap.backups.filter((b) => b.ok).length;
  const cardsHtml =
    snap.backups.length > 0
      ? snap.backups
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
          <span class="badge ${backupsOk === snap.backups.length ? "badge-ok" : "badge-warn"}">${backupsOk}/${snap.backups.length} ${esc(tr("正常", "Healthy"))}</span>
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
  const isComputeCluster =
    Boolean(hi.sharedSpace) ||
    hosts.some((h) => (h.gpus?.length ?? 0) > 0) ||
    hosts.length > 3;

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

  const healthyHosts = hosts.filter((h) => h.ok).length;
  const hostBadge =
    hosts.length > 0
      ? `<span class="badge ${healthyHosts === hosts.length ? "badge-ok" : "badge-warn"}">${healthyHosts}/${hosts.length} ${esc(tr("正常", "Healthy"))}</span>`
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
  if (hosts.length > 0) {
    pveHostsHtml = `
      <div class="collector-vitals" style="margin-top:0;padding-top:0;border-top:0">
        <div class="pve-hosts-grid">
          ${hosts.map((h) => renderPveHostCard(h, resolved, { canManage: canManageHosts })).join("")}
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
