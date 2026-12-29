import {
  getOplLang,
  initOplLangToggle,
  onOplLangChange,
  type OplLang,
  oplTr,
  resetCachedOplLangForTests,
  setOplLang,
  syncOplLangButton,
  toggleOplLang,
} from "../brand-kit/opl-lang.ts";

export type UiLocale = OplLang;

export {
  initOplLangToggle,
  onOplLangChange,
  resetCachedOplLangForTests,
  syncOplLangButton,
};

export function getUiLocale(): UiLocale {
  return getOplLang();
}

export function setUiLocale(next: UiLocale): void {
  setOplLang(next);
}

export function toggleUiLocale(): UiLocale {
  return toggleOplLang();
}

export function tr(zhText: string, enText: string): string {
  return oplTr(zhText, enText);
}

export function pickLocale(zhText: string | undefined, enText?: string | undefined): string {
  if (getOplLang() === "en" && enText && enText.trim().length > 0) {
    return enText;
  }
  return zhText ?? enText ?? "";
}

const DYNAMIC_EXACT_MAP: Readonly<Record<string, string>> = {
  "等待首轮 GCP 采集写入实时预算与资源估耗。":
    "Awaiting initial GCP collection cycle for live budget and usage estimates.",
  "D1 读取配额重置中，暂以台账基准展示；次日 00:00 UTC 后自动恢复实时快照。":
    "D1 daily read quota resetting; displaying ledger baseline until 00:00 UTC.",
  "D1 读取配额重置中，暂以赠金基线展示；次日 00:00 UTC 后自动恢复实时快照。":
    "D1 daily read quota resetting; displaying grant baseline until 00:00 UTC.",
  "连续 2 次探测通过，服务已恢复正常。":
    "2 consecutive probes succeeded; service has recovered.",
  "基准来自 2026-12-03 腾讯云控制台回读；绑定 QcloudFinanceBillReadOnlyAccess 只读密钥即可自动同步按产品消耗，余额可用「校对账单」更新。":
    "Baseline from 2026-12-03 Tencent Cloud readback; bind QcloudFinanceBillReadOnlyAccess for live product breakdown or update balance via Manual Snapshot.",
  // Alerts channel status & delivery summaries
  "需配置 ALERT_EMAIL_API_KEY (Resend) 或启用 Cloudflare 边缘发信网关":
    "Configure ALERT_EMAIL_API_KEY (Resend) or enable Cloudflare Edge Email Gateway",
  "需绑定 Cloudflare Email Service (send_email) 或配置 ALERT_EMAIL_API_KEY":
    "Bind Cloudflare Email Service (send_email) or configure ALERT_EMAIL_API_KEY",
  "未启用邮件通知；勾选启用并填入收件邮箱即可生效":
    "Email notifications disabled; enable and enter recipient addresses to activate",
  "已启用邮件通知，请填写至少 1 个收件邮箱":
    "Email notifications enabled; add at least 1 recipient email address",
  "Resend HTTPS API 已配置": "Resend HTTPS API configured",
  "缺少 Worker APNs 密钥（APNS_TEAM_ID / KEY_ID / PRIVATE_KEY / BUNDLE_ID）":
    "Missing Worker APNs credentials (APNS_TEAM_ID / KEY_ID / PRIVATE_KEY / BUNDLE_ID)",
  "APNs 凭据已就绪，可绑定 OPL Cloud 账号或用 OPL Link 手机端扫码完成设备配置":
    "APNs credentials ready; bind an OPL Cloud account or scan QR with OPL Link mobile",
  "已配置飞书 / 通用 HTTPS Webhook": "Feishu / generic HTTPS Webhook configured",
  "未填写 Webhook URL（可选）": "Webhook URL not set (optional)",
  "已通过 Resend 投递": "Delivered via Resend",
  "已投递": "Delivered",
  "已通过 Resend 回退投递": "Delivered via Resend fallback",
  "已通过 Cloudflare 回退投递": "Delivered via Cloudflare fallback",
  "未设置收件邮箱": "No recipient email configured",
  "未绑定 Cloudflare Email Service 或 Resend API Key":
    "Cloudflare Email Service or Resend API Key not configured",
  "未启用任何 OPL Link iOS 设备": "No active OPL Link iOS devices enabled",
  "尚未配置 APNs 密钥": "APNs credentials not configured",
  "HPKE 加密失败": "HPKE encryption failed",
  "未配置 Webhook URL": "Webhook URL not configured",
  "(未填)": "(unset)",
  "邮箱格式无效": "Invalid email format",
  "所有者邮箱无效": "Invalid owner email",
  // Collectors & billing products
  "其他": "Other",
  "轻量应用服务器": "Lighthouse",
  "云服务器 CVM": "Cloud Virtual Machine",
  "容器服务 TKE": "TKE Kubernetes Engine",
  "弹性容器服务 EKS": "TKE Serverless (EKS)",
  "Serverless 容器服务": "TKE Serverless (EKS)",
  "域名注册": "Domain Registration",
  "云硬盘 CBS": "Cloud Block Storage",
  "云硬盘CBS": "Cloud Block Storage",
  "对象存储 COS": "Cloud Object Storage",
  "COS 对象存储": "Cloud Object Storage",
  "NAT网关": "NAT Gateway",
  "负载均衡": "Cloud Load Balancer",
  "公网 IP": "Elastic Public IP",
  "文件存储CFS": "Cloud File Storage (CFS)",
  "月度计费精度差异": "Monthly Billing Rounding Adjustment",
  "云数据库PostgreSQL": "TencentDB for PostgreSQL",
  "私有网络 VPC": "VPC Network",
  "弹性公网IP": "Elastic Public IP",
  "等待首次原子快照写入": "Awaiting initial atomic snapshot write",
  "GCS 状态快照不存在 (404)": "GCS state snapshot not found (404)",
  "GITHUB_RUNNERS_TOKEN 未配置（可选只读 PAT）":
    "GITHUB_RUNNERS_TOKEN unconfigured (optional read-only PAT)",
  // AutoCast dynamic headlines & guardrails
  "等待双机旁路采集器首次推送产线与台账快照":
    "Awaiting initial pipeline & ledger snapshots from dual sidecar collectors",
  "生产工作台与远端发布节点唤醒后将自动上报最新封存、线上台账与流量数据":
    "Production workbench and remote publish node will report sealed builds, live ledger, and traffic metrics once active",
  "请立即暂停远端批次并核查创作者后台与 content_ledger.json 单写者记录":
    "Pause remote batch immediately and verify creator console against single-writer content_ledger.json",
  "请检查远端发布守护进程、浏览器 CDP 标签页与发布执行日志":
    "Inspect the remote publish daemon, browser CDP tabs, and dispatch logs",
  "请检查远端浏览器 CDP 标签页与发布执行日志":
    "Inspect remote browser CDP tabs and publish runner logs",
  "本机已封存交付包存在缺件待核查":
    "Sealed local delivery packages have missing artifacts requiring verification",
  "请在生产工作台运行目录校验核对成片交付文件完整性":
    "Run catalog integrity verification on the production workbench",
  "告警未投递": "Alert not delivered",
  "恢复通知未投递": "Recovery notice not delivered",
  "告警通道未启用": "Alert channel disabled",
  "租户已关闭产线告警": "Pipeline alerts disabled by tenant",
  "正在刷新 OPL Cloud 同步令牌…": "Refreshing OPL Cloud device sync token…",
  // Shared compute & storage dynamic labels / redactions
  "已隐藏": "Hidden",
  "空间管理员": "Space Admin",
  "共享网络卷": "Shared Network Volume",
  "共享存储池": "Shared Storage Pool",
  "存储专网": "Storage Fabric",
  "系统根盘": "Root Volume",
  "系统与本地盘": "Root & Local Disk",
  "科研计算节点": "Compute Node",
  "课题组计算资源": "Lab Compute Resources",
  "课题组算力内网交换网关": "Lab Compute Spine Gateway",
  "机房 25GbE 核心交换网关": "25GbE Core Spine Gateway",
  "深度学习训练节点": "DL Training Node",
  "医学大模型推理": "Medical LLM Inference",
  "公共推理专机": "Public Inference Gateway",
  "高通量 CPU 计算": "High-Throughput CPU",
  "大模型训练核心": "LLM Training Core",
  "AI 训练与微调": "AI Training & Fine-Tuning",
  "视觉与模型评估": "Vision & Evaluation",
  "生信与大内存 CPU": "Bioinfo & High-Memory CPU",
  "通用计算与中转": "General Compute & Staging",
  "并行 CPU 计算": "Parallel CPU Compute",
  "Slurm 并行 CPU": "Slurm Parallel CPU",
  "标准 CPU 池": "Standard CPU Pool",
  "通用 CPU 计算": "General CPU Compute",
  "生信专项计算": "Bioinformatics Compute",
  "边界与公共服务": "Edge & Shared Services",
  "边界服务主机": "Edge Service Host",
  "共享数据集 NAS": "Shared Dataset NAS",
  "NVMe 暂存盘": "NVMe Scratch",
  "生信高速盘": "Bioinfo Fast Scratch",
  "AI 主工作池 (NFSv4)": "AI Primary Workspace Pool (NFSv4)",
  "分布式算力主工作池 #2": "Distributed Primary Workspace Pool #2",
  "分布式基因活跃分析池 #1": "Distributed Bioinfo Active Pool #1",
  "生信活跃分析池 (分布式文件系统)": "Bioinfo Active Analysis Pool (Distributed FS)",
  "只读冷归档存储池 (ZFS)": "Read-Only Cold Archive Pool (ZFS)",
  "企业级冷归档阵列": "Enterprise Cold Archive Array",
  "Slurm 统一调度与记账 (6节点 · 960核)": "Slurm Unified Scheduler & Accounting (6 Nodes · 960c)",
  "FreeIPA 统一身份双主 HA (id-ha-01/02)": "FreeIPA Unified Identity Dual-Master HA (id-ha-01/02)",
  "边界出网代理与内网云台 (edge-gw-01)": "Edge Outbound Proxy & Intranet Cloud (edge-gw-01)",
  "公共双模型推理 API (4+4 Blackwell)": "Public Dual-Model Inference API (4+4 Blackwell)",
  "双主容器在线 · Kerberos / LDAP / HBAC 准入": "Dual-master containers online · Kerberos / LDAP / HBAC",
  "身份容器状态待核验": "Identity container status pending check",
  "代理 :7890 (4-IP SNAT) 与内网云台在线": "Proxy :7890 (4-IP SNAT) & intranet cloud online",
  "边界节点状态待核验": "Edge node status pending check",
  "slurmctld 状态待核验": "slurmctld status pending check",
  "统一作业调度": "Unified Job Scheduling",
  "统一身份认证": "Unified Identity & Auth",
  "边界公共服务": "Edge Shared Services",
  "公共推理网关": "Public Inference Gateway",
  "公共推理服务": "Public Inference Service",
  "纳管算力池": "Managed Pool",
  "四级 QoS": "4-Tier QoS",
  "双主副本": "Dual-Master Replicas",
  "海外代理": "Outbound Proxy",
  "公共应用": "Shared Apps",
  "Slurm 调度": "Slurm",
  "已纳管 · 支持 sbatch / srun": "Managed · sbatch / srun ready",
  "10GbE 科研计算与存储高速平面": "10GbE High-Speed Compute & Storage Fabric",
  "由控制面双机 HA 集中只读清洗上报（已过滤底层存储控面与带外网）":
    "Centralized read-only telemetry via HA control plane (storage control plane & OOB filtered)",
  "课题组代码与实验结果每日冷备（示例）": "Daily Lab Code & Results Cold Backup (Sample)",
  "推荐写入：多模态影像、大模型权重与活跃 AI 工作区":
    "Recommended write target: multimodal imaging, LLM weights, and active AI workspaces",
  "专池定位：多模态影像、大模型权重与活跃 AI 工作区；勿写入测序原始数据":
    "Dedicated role: multimodal imaging, LLM weights, and active AI workspaces; do not store raw sequencing data",
  "高水位限写：仅限在研生信中间结果，严禁写入 Raw FASTQ":
    "High-watermark restricted: active bioinfo intermediates only; no Raw FASTQ writes",
  "临界禁写（≥92%）：仅允许清理、压缩与归档迁出，勿跨区写入另一业务池":
    "Critical (>=92%): cleanup, compression, and archive offload only; do not spill into another domain pool",
  "AI · 影像 · 大模型主池": "AI · Imaging · Model Primary",
  "生信 · 多组学主池": "Bioinformatics · Multi-Omics Primary",
  "全网只读挂载 (/pool/archive-z01) · Raw Data 与结题归档":
    "Cluster-wide read-only mount (/pool/archive-z01) · Raw Data & completed project archive",
  "全网只读挂载 (/pool/archive-z02) · Raw Data 与休眠留底":
    "Cluster-wide read-only mount (/pool/archive-z02) · Raw Data & dormant account archive",
  "历史测序与影像冷归档（近满盘停写，正往 z01 疏散）":
    "Historical sequencing & imaging cold archive (read-only; migrating to z01)",
  "全网只读挂载 (/pool/archive) · Raw Data 与结题冷归档":
    "Cluster-wide read-only mount (/pool/archive) · Raw Data & completed project cold archive",
};

function translatePlanningSuffix(raw: string): string {
  return raw.replace(
    /\s*·\s*另有\s*(\d+)\s*季（(\d+)\s*集）在研规划中/g,
    (_, s, e) => ` · ${s} series (${e} eps) in active planning`,
  );
}

/**
 * Compacts verbose storage volume labels inside per-user breakdown pills while
 * remaining 100% locale-aware in both Chinese and English modes.
 */
export function compactStorageVolumeLabel(raw: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (s.includes("活跃分析池 #1") || s.includes("Active Pool #1")) {
    return getOplLang() === "en" ? "BioPool#1 (2PB)" : "活跃池#1 (2PB)";
  }
  if (s.includes("主工作池 #2") || s.includes("Primary Pool #2")) {
    return getOplLang() === "en" ? "WorkPool#2" : "主工作池#2";
  }
  if (s.includes("冷归档库 #1") || s.includes("Cold Archive #1")) {
    return getOplLang() === "en" ? "ZFS-Arch#1" : "ZFS归档#1";
  }
  if (s.includes("冷归档库 #2") || s.includes("Cold Archive #2")) {
    return getOplLang() === "en" ? "ZFS-Arch#2" : "ZFS归档#2";
  }
  if (s.includes("企业级冷归档阵列") || s.includes("冷归档阵列")) {
    return getOplLang() === "en" ? "Cold-Arch#3" : "冷归档阵列";
  }
  return localizeDynamicText(s);
}

/**
 * Translates server-persisted or pattern-formatted Chinese operational strings
 * (such as SQLite incident titles/summaries, quota notices, alert delivery logs,
 * AutoCast headlines, and snapshot notes) when the UI is in English mode,
 * while leaving user-authored content untouched.
 */
export function localizeDynamicText(raw: string | null | undefined, serviceNameEn?: string): string {
  const text = raw ?? "";
  if (!text || getOplLang() !== "en") return text;
  if (DYNAMIC_EXACT_MAP[text]) return DYNAMIC_EXACT_MAP[text]!;

  if (text.endsWith(" 可用性异常")) {
    const prefix = serviceNameEn || text.slice(0, -" 可用性异常".length);
    return `${prefix} Availability Disruption`;
  }

  const failMatch = /^连续\s*(\d+)\s*次探活未通过（([^）]+)），(.+)$/.exec(text);
  if (failMatch) {
    const count = failMatch[1]!;
    const codeRaw = failMatch[2]!
      .replace("连接异常或超时", "connection error or timeout")
      .replace(/\[已脱敏\]/g, "[redacted]");
    const tail = failMatch[3]!.includes("持续观测")
      ? "continuous recovery probing active."
      : "incident alert triggered.";
    return `${count} consecutive probes failed (${codeRaw}); ${tail}`;
  }

  const manualMatch = /^由\s+(.+?)\s+手工校对更新$/.exec(text);
  if (manualMatch) {
    return `Manually calibrated by ${manualMatch[1]}`;
  }

  if (text.includes("Cloudflare D1 免费版今日行读取配额已用尽")) {
    return "Cloudflare D1 free-tier daily row read quota reached; operations will resume automatically after 00:00 UTC.";
  }

  // Alerts channel details & delivery messages
  const cfFallbackMatch = /^Cloudflare Email Service \+ Resend 自动回退已就绪（发件域名\s+(.+?)）$/.exec(text);
  if (cfFallbackMatch) {
    return `Cloudflare Email Service + Resend fallback ready (sender domain ${cfFallbackMatch[1]})`;
  }
  const cfReadyMatch = /^Cloudflare Email Service 已就绪（发件域名\s+(.+?)）$/.exec(text);
  if (cfReadyMatch) {
    return `Cloudflare Email Service ready (sender domain ${cfReadyMatch[1]})`;
  }
  const apnsReadyMatch = /^APNs 凭据已就绪\s*·\s*(\d+)\s*台设备已启用端到端加密推送$/.exec(text);
  if (apnsReadyMatch) {
    return `APNs credentials ready · ${apnsReadyMatch[1]} device(s) enabled for E2EE push`;
  }
  const devCountMatch = /^(\d+)\s*台设备$/.exec(text);
  if (devCountMatch) {
    return `${devCountMatch[1]} device(s)`;
  }
  const cfSentMatch = /^Cloudflare Email Service 已投递至\s+(.+)$/.exec(text);
  if (cfSentMatch) {
    return `Delivered via Cloudflare Email Service to ${cfSentMatch[1]}`;
  }
  const resendSentMatch = /^Resend API 已投递至\s+(.+)$/.exec(text);
  if (resendSentMatch) {
    return `Delivered via Resend API to ${resendSentMatch[1]}`;
  }
  const allDeliveredMatch = /^已全部送达（含 (?:Resend|Cloudflare) 回退）：(.+)$/.exec(text);
  if (allDeliveredMatch) {
    const body = allDeliveredMatch[1]!
      .replace(/已通过 Resend 回退投递/g, "Resend fallback")
      .replace(/已通过 Cloudflare 回退投递/g, "Cloudflare fallback")
      .replace(/已通过 Resend 投递/g, "Delivered via Resend")
      .replace(/已投递/g, "Delivered");
    return `All delivered (with fallback): ${body}`;
  }
  const partialMatch = /^部分送达\s*\((.+)\)$/.exec(text);
  if (partialMatch) {
    return `Partially delivered (${partialMatch[1]})`;
  }
  if (text.startsWith("未完成 Cloudflare 收件验证")) {
    return "Cloudflare recipient verification pending (confirm verification email or configure ALERT_EMAIL_API_KEY)";
  }
  if (text.startsWith("已记录绑定账号；当前会话缺少 OPL Cloud 同步令牌")) {
    return "Account recorded; sign in again via OPL Cloud to sync devices automatically, or bind via QR code below.";
  }

  // Tencent / GCP billing & collector dynamic notes
  const txLiveMatch = /^腾讯云 Billing API 实时同步（(\S+)\s+累计账单.+）$/.exec(text);
  if (txLiveMatch) {
    return `Live Tencent Cloud Billing API sync (${txLiveMatch[1]} MTD spend & balance)`;
  }
  const txDerivedMatch =
    /^腾讯云 Billing API 实时同步（(\S+)\s+净消耗\s+(¥[\d.]+)；可用余额按\s+(\S+)\s+实测\s+(¥[\d.]+)\s+联动扣减账单净增\s+(¥[\d.]+)）$/.exec(
      text,
    );
  if (txDerivedMatch) {
    return `Live Tencent Cloud Billing API (${txDerivedMatch[1]} net spend ${txDerivedMatch[2]}; balance synced from ${txDerivedMatch[3]} verified ${txDerivedMatch[4]} minus ${txDerivedMatch[5]} live bill delta)`;
  }
  const txHybridMatch = /^腾讯云 Billing API 实时同步（(\S+)\s+净消耗\s+(¥[\d.]+).+）$/.exec(text);
  if (txHybridMatch) {
    return `Live Tencent Cloud Billing API (${txHybridMatch[1]} net spend ${txHybridMatch[2]}; balance using calibrated snapshot)`;
  }
  if (text.startsWith("腾讯云余额 API 已同步")) {
    return "Tencent Cloud balance API synced; monthly spend using cached snapshot";
  }
  const gcsTimeoutMatch = /^GCS 快照超时\s*\((.+?) 分钟未同步\)$/.exec(text);
  if (gcsTimeoutMatch) {
    return `GCS snapshot stale (${gcsTimeoutMatch[1]}m since last sync)`;
  }
  const dnsDriftMatch = /^期望\s+(.+?)，实际解析为\s+(.+)$/.exec(text);
  if (dnsDriftMatch) {
    return `Expected ${dnsDriftMatch[1]}, resolved to ${dnsDriftMatch[2]}`;
  }

  // AutoCast dynamic headlines, subheadlines & recommendations
  const waveBaseMatch = /^Wave\s+(.+?)\s*全库剪纸收官基线$/.exec(text);
  if (waveBaseMatch) {
    return `Wave ${waveBaseMatch[1]} Full-Catalog Papercut Finale Baseline`;
  }
  const acOutdatedRec = /^本机有\s*(\d+)\s*集勘误更新待同步替换$/.exec(text);
  if (acOutdatedRec) {
    return `${acOutdatedRec[1]} revised episode(s) staged locally for replacement`;
  }
  const acSaveRateRec = /^播藏率\s*([\d.]+)%\s*·\s*长尾高需求选题（适合后续延展或精品重做）$/.exec(text);
  if (acSaveRateRec) {
    return `${acSaveRateRec[1]}% save-to-view rate · High evergreen demand (strong sequel / remaster candidate)`;
  }

  const withPlan = translatePlanningSuffix(text);
  const acDupHl = /^触发单写者对账红线：检测到重复笔记\s*\((\d+)\)\s*或重复剧集\s*\((\d+)\)$/.exec(withPlan);
  if (acDupHl) {
    return `Single-writer guardrail triggered: duplicate notes (${acDupHl[1]}) or episodes (${acDupHl[2]}) detected`;
  }
  const acStallHl = /^远端发布批次疑似停滞（已超\s*(\d+)\s*分钟无新进度）$/.exec(withPlan);
  if (acStallHl) {
    return `Remote publish batch appears stalled (no progress for >${acStallHl[1]}m)`;
  }
  const acQuotaHl = /^远端发布守护处于配额保护待续态(?:（(.+)）)?$/.exec(withPlan);
  if (acQuotaHl) {
    return `Remote publish daemon in quota-wait protection${acQuotaHl[1] ? ` (${acQuotaHl[1]})` : ""}`;
  }
  const acPausedHl = /^远端发布队列处于暂停保护态(?:（(.+)）)?$/.exec(withPlan);
  if (acPausedHl) {
    return `Remote publish queue paused${acPausedHl[1] ? ` (${acPausedHl[1]})` : ""}`;
  }
  const acPausedSub = /^正式系列已上线\s*(\d+\/\d+)\s*集（(\d+)\s*季）·\s*待续发\s*(\d+)\s*集(.*)$/.exec(withPlan);
  if (acPausedSub) {
    return `Live ${acPausedSub[1]} eps (${acPausedSub[2]} series) · ${acPausedSub[3]} eps queued${acPausedSub[4]}`;
  }
  const acCdpHl = /^有\s*(\d+)\s*集新成片待首发\s*·\s*远端 CDP 桥待唤醒$/.exec(withPlan);
  if (acCdpHl) {
    return `${acCdpHl[1]} new episode(s) queued for premiere · Remote CDP bridge awaiting wakeup`;
  }
  const acCdpSub = /^正式系列已封存\s*(\d+)\s*季\s*(\d+)\s*集\s*·\s*线上已核验\s*(\d+)\s*集(.*)$/.exec(withPlan);
  if (acCdpSub) {
    return `Sealed ${acCdpSub[1]} series / ${acCdpSub[2]} eps · Live verified ${acCdpSub[3]} eps${acCdpSub[4]}`;
  }
  const acRunHl = /^远端发布流水线正在实时推进(?:（当前批次\s*(\d+\/\d+)）)?\s*·\s*正式系列已上线\s*(\d+\/\d+)\s*集$/.exec(withPlan);
  if (acRunHl) {
    return `Remote publish pipeline running${acRunHl[1] ? ` (batch ${acRunHl[1]})` : ""} · Live ${acRunHl[2]} eps`;
  }
  const acRunSub = /^已封存\s*(\d+)\s*季\s*(\d+)\s*集\s*·\s*待首发\s*(\d+)\s*集(.*)$/.exec(withPlan);
  if (acRunSub) {
    return `Sealed ${acRunSub[1]} series / ${acRunSub[2]} eps · ${acRunSub[3]} eps pending premiere${acRunSub[4]}`;
  }
  const acAlignedHl = /^双端全量零差额对齐\s*·\s*(\d+)\s*季\s*(\d+)\s*集全部线上核验通过$/.exec(withPlan);
  if (acAlignedHl) {
    return `100% Dual-End Parity · All ${acAlignedHl[1]} series / ${acAlignedHl[2]} episodes verified live`;
  }
  const acAlignedSub = /^本机封存与线上台账 SHA-256 100% 一致\s*·\s*零重复笔记(.*)$/.exec(withPlan);
  if (acAlignedSub) {
    return `Local master & live ledger SHA-256 100% aligned · 0 duplicate notes${acAlignedSub[1]}`;
  }
  const acHealthyHl = /^产线健康运行\s*·\s*已封存\s*(\d+)\s*季\s*(\d+)\s*集\s*\/\s*线上已核验\s*(\d+)\s*集$/.exec(withPlan);
  if (acHealthyHl) {
    return `Pipeline Healthy · Sealed ${acHealthyHl[1]} series / ${acHealthyHl[2]} eps · Live verified ${acHealthyHl[3]} eps`;
  }
  const acHealthySub = /^待发布新集\s*(\d+)\s*集(?:\s*·\s*勘误待替换\s*(\d+)\s*集)?(.*)$/.exec(withPlan);
  if (acHealthySub) {
    return `${acHealthySub[1]} new eps pending${acHealthySub[2] ? ` · ${acHealthySub[2]} revisions queued` : ""}${acHealthySub[3]}`;
  }

  const backupAgeMatch = /^最近同步\s*([\d.]+h)\s*前（阈值\s*(\d+h)）$/.exec(withPlan);
  if (backupAgeMatch) {
    return `Last synced ${backupAgeMatch[1]} ago (threshold ${backupAgeMatch[2]})`;
  }

  return withPlan
    .replace(/\[已脱敏\]/g, "[redacted]")
    .replace(/\s*\[休眠待归档\]/g, " [Dormant]")
    .replace(/（示例预览）/g, " (Sample Preview)")
    .replace(/共享科研计算与存储集群/g, "Shared Research Compute & Storage Cluster")
    .replace(/分布式算力主工作池 #2/g, "Distributed Primary Workspace Pool #2")
    .replace(/分布式基因活跃分析池 #1/g, "Distributed Bioinfo Active Pool #1")
    .replace(/ZFS 冷归档库/g, "ZFS Cold Archive")
    .replace(/企业级冷归档阵列/g, "Enterprise Cold Archive Array")
    .replace(/\((\d+\/\d+)台在线\)/g, "($1 online)")
    .replace(/标准池\s*/g, "Std Pool ")
    .replace(/标准 CPU 池/g, "Standard CPU Pool")
    .replace(/Slurm 并行 CPU/g, "Slurm Parallel CPU")
    .replace(/边界与公共服务/g, "Edge & Shared Services")
    .replace(/边界服务主机/g, "Edge Service Host")
    .replace(/系统与本地盘/g, "Root & Local Disk")
    .replace(
      /空闲 (\d+\/\d+) 核 \((\d+) 台\) · 运行 (\d+) \/ 排队 (\d+)(?: · 可抢占 (\d+))?/g,
      (_, c, n, r, p, pr) =>
        `Idle ${c} cores (${n} nodes) · Running ${r} / Queued ${p}${pr ? ` · Preemptible ${pr}` : ""}`,
    )
    .replace(/(\d+) 台 · (\d+) 核 \(含 ext-share (\d+) 核\)/g, "$1 nodes · $2 cores (incl. ext-share $3c)")
    .replace(/opl-net-hub:7890 \((\d+) 节点统一收口\)/g, "opl-net-hub:7890 ($1 nodes unified)")
    .replace(/纯 NCCL/g, "Pure NCCL")
    .replace(/\s+就绪$/g, " Ready")
    .replace(/已分配 (\d+\/\d+) 核/g, "$1 cores allocated")
    .replace(/Slurm\(([^)]+?) (\d+\/\d+)核已分配\)/g, "Slurm($1 $2c alloc)")
    .replace(/Slurm 统一调度/g, "Slurm Managed")
    .replace(/公共推理常驻 · 平均算力/g, "Inference Service · Avg Util")
    .replace(/公共推理常驻/g, "Inference Service")
    .replace(/(\d+)张占显存低算力/g, "$1 idle VRAM hold")
    .replace(/空闲 ~(\d+\/\d+) 核/g, "Free ~$1 Cores")
    .replace(/空闲 (\d+\/\d+)/g, "Free $1")
    .replace(/内存余 /g, "RAM Free ")
    .replace(/内存 /g, "RAM ")
    .replace(/根盘 /g, "Root ")
    .replace(/余 ([\d.]+ \/ [\d.]+ TiB) \(已用 ([\d.]+%)\)/g, "Free $1 ($2 used)")
    .replace(/(\d+) 台计算节点 · (\d+) 个存储卷/g, "$1 Compute Nodes · $2 Storage Volumes")
    .replace(/采集超时或不可达：/g, "Collection timeout or unreachable: ")
    .replace(/共享号@/g, "shared@")
    .replace(/容器:/g, "container:")
    .replace(/深度学习训练节点/g, "DL Training Node")
    .replace(/医学大模型推理/g, "Medical LLM Inference")
    .replace(/公共推理专机/g, "Public Inference Gateway")
    .replace(/高通量 CPU 计算/g, "High-Throughput CPU")
    .replace(/主力训练节点/g, "Primary Training Node")
    .replace(/大模型推理节点/g, "LLM Inference Node")
    .replace(/公共推理网关/g, "Public Inference Gateway")
    .replace(/生信与多组学计算节点/g, "Bioinfo & Multi-Omics CPU Node")
    .replace(/课题组共享数据集存储/g, "Lab Shared Dataset Storage")
    .replace(/真武大模型机/g, "Zhenwu LLM Host")
    .replace(/核心训练机/g, "Core Training Host")
    .replace(/多卡评估机/g, "Multi-GPU Eval Host")
    .replace(/大内存计算/g, "High-Memory CPU")
    .replace(/高密 CPU 池/g, "Dense CPU Pool")
    .replace(/通用 CPU 节点/g, "General CPU Node")
    .replace(/生信节点/g, "Bioinfo Node")
    .replace(/:主目录$/g, ":Home")
    .replace(/:NVMe暂存盘$/g, ":NVMe-Scratch")
    .replace(/:生信高速盘$/g, ":Bioinfo-Scratch")
    .replace(/课题组计算资源/g, "Lab Compute Resources")
    .replace(/^链路速率$/, "Link Speed")
    .replace(/^上联延迟$/, "Uplink Latency")
    .replace(/^角色$/, "Role")
    .replace(/^服务$/, "Service")
    .replace(/^常驻服务$/, "Resident Service")
    .replace(/^Slurm 调度$/, "Slurm")
    .replace(/^SSH 直连$/, "SSH Login")
    .replace(/^CPU 负载$/, "CPU Load")
    .replace(/^CPU负载$/, "CPU Load")
    .replace(/^内存$/, "Memory")
    .replace(/^根分区$/, "Root Disk")
    .replace(/^网络平面$/, "Network Fabric")
    .replace(/^总容量$/, "Total Capacity")
    .replace(/^剩余可用$/, "Free Capacity")
    .replace(/^使用率$/, "Utilization")
    .replace(/^准入指引$/, "Write Policy")
    .replace(/^服务协议$/, "Protocols")
    .replace(/^容量状态$/, "Capacity")
    .replace(/AI 卡 #/g, "AI Card #")
    .replace(/算力 /g, "Util ")
    .replace(/显存 /g, "VRAM ")
    .replace(/常驻: /g, "Service: ")
    .replace(/占用: /g, "Owner: ")
    .replace(/主力开发与聚合中枢/g, "Flagship Dev & Telemetry Hub")
    .replace(/主力 GPU 算力工作站/g, "Primary GPU Workstation")
    .replace(/按需 GPU 渲染与游戏主机/g, "On-Demand GPU & Gaming Node")
    .replace(/常驻发布与容器节点/g, "Always-On Publisher & Container Node")
    .replace(/便携重算力工作站/g, "Portable High-Memory GPU Workstation")
    .replace(/实验室常驻跳板与备用虚拟化/g, "Lab Always-On Jump & Tart Backup")
    .replace(/实验室辅助计算节点/g, "Lab Auxiliary Compute Node")
    .replace(/轻量移动办公笔记本/g, "Ultralight Portable Laptop")
    .replace(/全闪热存储与状态网关/g, "All-Flash Hot NAS & Cockpit")
    .replace(/冷热数据湖存储阵列/g, "Data Lake NAS Array")
    .replace(/实验室主力存储阵列/g, "Lab Primary NAS Array")
    .replace(/跨境边缘中继枢纽/g, "Edge Relay Hub")
    .replace(/S4 休眠待唤醒/g, "S4 Hibernated (WOL Ready)")
    .replace(/按需待机休眠中/g, "On-Demand Standby Sleep")
    .replace(/(\d+)\s*核/g, "$1 Cores");
}
