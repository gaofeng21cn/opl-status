import type {
  EdgeCapabilitiesSnapshot,
  Env,
  RuntimeEnvironmentItem,
  RuntimeEnvironmentReport,
} from "../src/types.ts";

function hasLocalEmail(env: Env): boolean {
  return Boolean(
    (env.ALERT_EMAIL && typeof env.ALERT_EMAIL.send === "function") ||
      env.ALERT_EMAIL_API_KEY?.trim(),
  );
}

function hasLocalApns(env: Env): boolean {
  return Boolean(
    env.APNS_TEAM_ID?.trim() &&
      env.APNS_KEY_ID?.trim() &&
      env.APNS_PRIVATE_KEY?.trim() &&
      env.APNS_BUNDLE_ID?.trim(),
  );
}

function hasLocalTencent(env: Env): boolean {
  return Boolean(
    env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() &&
      env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim(),
  );
}

function hasLocalGcp(env: Env): boolean {
  return Boolean(env.GCP_READONLY_SA_JSON?.trim() || env.GCP_USE_METADATA_AUTH === "true");
}

/**
 * Declarative Server Environment Contract:
 * Evaluates which server (Primary vs Edge) currently hosts each required or federated capability,
 * exposing ONLY boolean readiness and active placement (zero secret values ever returned).
 */
export function evaluateRuntimeEnvironment(
  env: Env,
  edgeCaps: EdgeCapabilitiesSnapshot | null,
): RuntimeEnvironmentReport {
  const isCloudRunPrimary = env.RUNTIME_KIND === "gcp-cloud-run";
  const hasProxySecret = Boolean(env.PRIMARY_PROXY_SECRET?.trim());
  const edgeFederated = isCloudRunPrimary && hasProxySecret && edgeCaps !== null;

  const sessionReady = Boolean(env.SESSION_SECRET?.trim());
  const ingestReady = Boolean(env.INGEST_TOKEN?.trim());
  const localOidc = Boolean(env.OIDC_CLIENT_SECRET?.trim());
  const localTokenAuth = Boolean(env.ADMIN_ACCESS_TOKEN?.trim() && env.ADMIN_ACCESS_TOKEN.trim().length >= 16);
  const edgeOidc = Boolean(edgeCaps?.oidcConfigured);

  const localEmail = hasLocalEmail(env);
  const edgeEmail = Boolean(edgeCaps && edgeCaps.emailProvider !== "unconfigured");

  const localApns = hasLocalApns(env);
  const edgeApns = Boolean(edgeCaps?.apnsConfigured);

  const localTencent = hasLocalTencent(env);
  const edgeTencent = Boolean(edgeCaps?.tencentBillingConfigured);

  const localGcp = hasLocalGcp(env);
  const localGithub = Boolean(env.GITHUB_RUNNERS_TOKEN?.trim());
  const stateGcsReady = !isCloudRunPrimary || Boolean(env.STATE_GCS_BUCKET?.trim());

  const items: RuntimeEnvironmentItem[] = [
    {
      id: "session_auth",
      label: "跨云会话与令牌加密密钥",
      labelEn: "Cross-Cloud Session & Token Encryption Key",
      category: "security",
      placementRule: "shared_both",
      state: sessionReady ? "ready_local" : "missing_required",
      activeHost: sessionReady ? (isCloudRunPrimary ? "both" : "primary") : "none",
      envKeys: ["SESSION_SECRET", "PRIMARY_PROXY_SECRET"],
      detail: sessionReady
        ? hasProxySecret
          ? "主备共享 HMAC 会话签名与 AES-256-GCM 令牌信封，跨云边缘桥接鉴权已激活"
          : "会话签名已配置（单运行时模式，未启用跨云边缘桥接密钥）"
        : "缺少 SESSION_SECRET 会话签名密钥",
      detailEn: sessionReady
        ? hasProxySecret
          ? "Shared HMAC session signing & AES-256-GCM token envelope active across primary and edge"
          : "Session signing configured (single-runtime mode without edge federation secret)"
        : "Missing required SESSION_SECRET signing key",
    },
    {
      id: "state_storage",
      label: "持久化状态数据库",
      labelEn: "Persistent State Database",
      category: "storage",
      placementRule: "primary_only",
      state: stateGcsReady ? "ready_local" : "missing_required",
      activeHost: "primary",
      envKeys: isCloudRunPrimary ? ["STATE_GCS_BUCKET", "CRON_SECRET"] : ["DB (Cloudflare D1)"],
      detail: isCloudRunPrimary
        ? stateGcsReady
          ? `Cloud Run 原生 SQLite + GCS 原子快照 (${env.STATE_GCS_BUCKET}) · Cloudflare D1 热备自动同步`
          : "Cloud Run 未绑定 STATE_GCS_BUCKET，重启后将丢失内存 SQLite 数据"
        : "Cloudflare D1 原生 SQLite 存储",
      detailEn: isCloudRunPrimary
        ? stateGcsReady
          ? `Cloud Run native SQLite + atomic GCS snapshot (${env.STATE_GCS_BUCKET}) · Cloudflare D1 hot standby synced`
          : "STATE_GCS_BUCKET not bound on Cloud Run; in-memory SQLite state will not persist across restarts"
        : "Cloudflare D1 native SQLite storage",
    },
    {
      id: "oidc_sso",
      label: "管理员认证（OIDC / 免 IdP 管理令牌）",
      labelEn: "Administrator Authentication (OIDC / Admin Token)",
      category: "auth",
      placementRule: "primary_or_edge",
      state:
        localOidc || localTokenAuth
          ? "ready_local"
          : edgeOidc || isCloudRunPrimary
            ? "ready_edge_federated"
            : "missing_required",
      activeHost:
        (localOidc || localTokenAuth) && edgeOidc
          ? "both"
          : localOidc || localTokenAuth
            ? "primary"
            : edgeOidc || isCloudRunPrimary
              ? "edge"
              : "none",
      envKeys: ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "ADMIN_ACCESS_TOKEN"],
      detail: localOidc
        ? localTokenAuth
          ? "已同时配置 OIDC 单点登录与 ADMIN_ACCESS_TOKEN 应急令牌"
          : "当前运行时直连 OIDC 令牌交换"
        : localTokenAuth
          ? "已启用免外部 IdP 的 ADMIN_ACCESS_TOKEN 运维令牌登录"
          : edgeOidc || isCloudRunPrimary
            ? "由 Cloudflare Edge (edge-auth) 托管密钥完成 OIDC 授权并签发跨云加密会话"
            : "需配置 OIDC_CLIENT_SECRET 或 ADMIN_ACCESS_TOKEN（至少 16 位）以启用管理视图",
      detailEn: localOidc
        ? localTokenAuth
          ? "Both OIDC SSO and emergency ADMIN_ACCESS_TOKEN are configured"
          : "Direct OIDC token exchange active on primary runtime"
        : localTokenAuth
          ? "IdP-free ADMIN_ACCESS_TOKEN authentication active"
          : edgeOidc || isCloudRunPrimary
            ? "Delegated to Cloudflare Edge (edge-auth) for OIDC handshake and cross-cloud encrypted session issuance"
            : "Configure OIDC_CLIENT_SECRET or ADMIN_ACCESS_TOKEN (>= 16 chars) to enable admin views",
    },
    {
      id: "alert_email",
      label: "告警邮件投递 (Cloudflare Email / Resend)",
      labelEn: "Alert Email Delivery (Cloudflare Email / Resend)",
      category: "alerts",
      placementRule: "primary_or_edge",
      state: localEmail ? "ready_local" : edgeEmail ? "ready_edge_federated" : "optional_unconfigured",
      activeHost: localEmail && edgeEmail ? "both" : localEmail ? "primary" : edgeEmail ? "edge" : "none",
      envKeys: ["ALERT_EMAIL (send_email)", "ALERT_EMAIL_API_KEY"],
      detail: localEmail
        ? "当前节点本地持有邮件投递凭据"
        : edgeEmail
          ? `经 Cloudflare Edge 网关安全桥接 (${edgeCaps?.emailProvider})`
          : "未在主站或边缘节点检测到发信凭据",
      detailEn: localEmail
        ? "Email delivery credentials held locally on current runtime"
        : edgeEmail
          ? `Bridged securely via Cloudflare Edge gateway (${edgeCaps?.emailProvider})`
          : "No email delivery credentials detected on primary or edge",
    },
    {
      id: "alert_apns",
      label: "iOS 端到端加密推送 (APNs + HPKE)",
      labelEn: "iOS E2EE Push Notifications (APNs + HPKE)",
      category: "alerts",
      placementRule: "primary_or_edge",
      state: localApns ? "ready_local" : edgeApns ? "ready_edge_federated" : "optional_unconfigured",
      activeHost: localApns && edgeApns ? "both" : localApns ? "primary" : edgeApns ? "edge" : "none",
      envKeys: ["APNS_TEAM_ID", "APNS_KEY_ID", "APNS_BUNDLE_ID", "APNS_PRIVATE_KEY"],
      detail: localApns
        ? "主站直连 Apple APNs 投递 HPKE 端到端加密载荷"
        : edgeApns
          ? "经 Cloudflare Edge 网关代签投递 HPKE 端到端加密载荷"
          : "未配置 APNs 证书（可选）",
      detailEn: localApns
        ? "Primary connects directly to Apple APNs for HPKE E2EE payloads"
        : edgeApns
          ? "Signed and delivered via Cloudflare Edge gateway for HPKE E2EE payloads"
          : "APNs credentials unconfigured (optional)",
    },
    {
      id: "tencent_billing",
      label: "腾讯云实时账单与流量包采集",
      labelEn: "Tencent Cloud Live Billing & Traffic Collector",
      category: "collectors",
      placementRule: "primary_or_edge",
      state: localTencent ? "ready_local" : edgeTencent ? "ready_edge_federated" : "optional_unconfigured",
      activeHost: localTencent && edgeTencent ? "both" : localTencent ? "primary" : edgeTencent ? "edge" : "none",
      envKeys: ["TENCENTCLOUD_BILLING_SECRET_ID", "TENCENTCLOUD_BILLING_SECRET_KEY"],
      detail: localTencent
        ? "主站直连腾讯云 Billing / Lighthouse 只读 API"
        : edgeTencent
          ? "Cloudflare Edge 持有只读 CAM 密钥，主站经边缘网关安全桥接实时同步"
          : "未配置只读账单密钥，自动回退至台账基线或手工校对快照",
      detailEn: localTencent
        ? "Primary connects directly to Tencent Cloud read-only Billing / Lighthouse APIs"
        : edgeTencent
          ? "Read-only CAM credentials held on Cloudflare Edge; synced via authenticated edge federation"
          : "Read-only billing keys unconfigured; falling back to static ledger baseline or manual snapshot",
    },
    {
      id: "gcp_collector",
      label: "GCP 实例、冷备桶与预算采集",
      labelEn: "GCP Compute, Offsite Backup & Budget Collector",
      category: "collectors",
      placementRule: "primary_or_edge",
      state: localGcp ? "ready_local" : "optional_unconfigured",
      activeHost: localGcp ? "primary" : "none",
      envKeys: ["GCP_USE_METADATA_AUTH", "GCP_READONLY_SA_JSON"],
      detail:
        env.GCP_USE_METADATA_AUTH === "true"
          ? "Cloud Run 服务账号 Metadata 免密直连 GCP Storage / Compute / Budgets API"
          : localGcp
            ? "通过只读服务账号 JSON 巡检 GCP 资源"
            : "未启用 GCP 资源采集（可选）",
      detailEn:
        env.GCP_USE_METADATA_AUTH === "true"
          ? "Keyless Cloud Run Metadata Server access to GCP Storage / Compute / Budgets APIs"
          : localGcp
            ? "Inspecting GCP resources via read-only Service Account JSON"
            : "GCP resource collector disabled (optional)",
    },
    {
      id: "host_and_runner_probes",
      label: "宿主机遥测接收与 GitHub Runners 巡检",
      labelEn: "Host Telemetry Ingest & GitHub Runners Probe",
      category: "collectors",
      placementRule: "optional",
      state: ingestReady && localGithub ? "ready_local" : ingestReady ? "ready_local" : "missing_required",
      activeHost: ingestReady ? "primary" : "none",
      envKeys: ["INGEST_TOKEN", "HOME_INFRA_INGEST_TOKEN", "GITHUB_RUNNERS_TOKEN"],
      detail: ingestReady
        ? localGithub
          ? "宿主机推送令牌与 GitHub Runners 只读令牌均已就绪"
          : "宿主机推送令牌已就绪（GitHub Runners 只读令牌未配，为可选）"
        : "缺少 INGEST_TOKEN 宿主机推送鉴权令牌",
      detailEn: ingestReady
        ? localGithub
          ? "Both host telemetry ingest token and read-only GitHub Runners token are ready"
          : "Host telemetry ingest token ready (optional GitHub Runners token unconfigured)"
        : "Missing required INGEST_TOKEN for host telemetry authentication",
    },
  ];

  return {
    architecture: isCloudRunPrimary && hasProxySecret ? "dual-cloud" : "single-runtime",
    primaryRuntime: env.RUNTIME_KIND || "cloudflare-worker",
    edgeFederated,
    items,
  };
}
