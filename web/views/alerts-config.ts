import { renderSVG } from "uqr";
import { INSTANCE_CONFIG } from "../../config/instance.config.ts";
import {
  alertChannelLabel,
  deliveryStatusBadge,
  deliveryStatusMeta,
  esc,
  fmtLocalTime,
} from "../shared/format.ts";
import { localizeDynamicText, pickLocale, tr } from "../shared/i18n.ts";
import type { ActiveView, AdminAlertsResponse, ServiceTier, StatusResponse } from "../shared/types.ts";

export interface AlertsControllerDeps {
  appRoot: HTMLElement;
  getCurrentData: () => StatusResponse | null;
  getCurrentView: () => ActiveView;
  renderAuthControls: (data: StatusResponse) => void;
  navigateToView: (view: ActiveView) => void;
}

interface AlertsFormDraft {
  enabled: boolean;
  notifyOnDegraded: boolean;
  notifyOnRecovery: boolean;
  minTier: ServiceTier;
  cooldownMinutes: number;
  emailEnabled: boolean;
  fromName: string;
  fromAddress: string;
  recipientsText: string;
  pushEnabled: boolean;
  targetEnabled: Record<string, boolean>;
  webhookEnabled: boolean;
  webhookUrl: string;
  clearWebhookUrl: boolean;
}

function pushSourceLabel(source?: string): string {
  switch (source) {
    case "opl_cloud":
      return tr("OPL Cloud 账号同步", "OPL Cloud Sync");
    case "qr_bind":
      return tr("手机扫码绑定", "QR Paired");
    case "ingest":
      return tr("宿主机同步", "Host Sync");
    default:
      return tr("手工录入", "Manual");
  }
}

function buildInitialFormDraft(
  settings: AdminAlertsResponse["settings"],
  suggestedEmail?: AdminAlertsResponse["suggestedEmail"],
): AlertsFormDraft {
  const recipientsText =
    settings.email.recipients.length === 0 && suggestedEmail?.verified
      ? suggestedEmail.email
      : settings.email.recipients.join(", ");
  const targetEnabled: Record<string, boolean> = {};
  for (const t of settings.oplLinkPush.targets) {
    targetEnabled[t.id] = t.enabled;
  }
  return {
    enabled: settings.enabled,
    notifyOnDegraded: settings.notifyOnDegraded,
    notifyOnRecovery: settings.notifyOnRecovery,
    minTier: settings.minTier,
    cooldownMinutes: settings.cooldownMinutes,
    emailEnabled: settings.email.enabled,
    fromName: settings.email.fromName,
    fromAddress: settings.email.fromAddress,
    recipientsText,
    pushEnabled: settings.oplLinkPush.enabled,
    targetEnabled,
    webhookEnabled: settings.webhook.enabled,
    webhookUrl: "",
    clearWebhookUrl: false,
  };
}

function normalizeRecipientList(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function createAlertsController(deps: AlertsControllerDeps): {
  load: () => Promise<void>;
  render: () => void;
  stopPolling: () => void;
  reset: () => void;
  hasData: () => boolean;
  hasUnsavedChanges: () => boolean;
} {
  type DeliveryFilterKey = "all" | "failed" | "email" | "opl_link_push" | "webhook";
  let alertsData: AdminAlertsResponse | null = null;
  let formDraft: AlertsFormDraft | null = null;
  let alertsNotice = "";
  let alertsNoticeTone: "info" | "ok" | "warn" = "info";
  let deliveryFilter: DeliveryFilterKey = "all";
  let draftNewTarget: { name: string; apnsToken: string; publicKey: string; sandbox: boolean } | null = null;
  let draftRemovedTargetIds = new Set<string>();
  let activeQrBind: { pollKey: string; uri: string; expiresAt: string } | null = null;
  let qrPollTimer: number | null = null;

  const stopPolling = (): void => {
    if (qrPollTimer !== null) {
      window.clearInterval(qrPollTimer);
      qrPollTimer = null;
    }
  };

  const reset = (): void => {
    stopPolling();
    activeQrBind = null;
    alertsData = null;
    formDraft = null;
    deliveryFilter = "all";
    draftNewTarget = null;
    draftRemovedTargetIds = new Set<string>();
  };

  const hasUnsavedChanges = (): boolean => {
    if (!alertsData || !formDraft) return false;
    const s = alertsData.settings;
    if (draftRemovedTargetIds.size > 0) return true;
    if (draftNewTarget && draftNewTarget.apnsToken && draftNewTarget.publicKey) return true;
    if (formDraft.enabled !== s.enabled) return true;
    if (formDraft.notifyOnDegraded !== s.notifyOnDegraded) return true;
    if (formDraft.notifyOnRecovery !== s.notifyOnRecovery) return true;
    if (formDraft.minTier !== s.minTier) return true;
    if (Number(formDraft.cooldownMinutes) !== Number(s.cooldownMinutes)) return true;
    if (formDraft.emailEnabled !== s.email.enabled) return true;
    if (formDraft.fromName.trim() !== s.email.fromName.trim()) return true;
    if (formDraft.fromAddress.trim() !== s.email.fromAddress.trim()) return true;
    const draftRecipients = normalizeRecipientList(formDraft.recipientsText);
    const savedRecipients = s.email.recipients.map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (
      draftRecipients.length !== savedRecipients.length ||
      draftRecipients.some((r, idx) => r !== savedRecipients[idx])
    ) {
      const isPurePrefill =
        savedRecipients.length === 0 &&
        !formDraft.emailEnabled &&
        alertsData.suggestedEmail?.verified &&
        draftRecipients.length === 1 &&
        draftRecipients[0] === alertsData.suggestedEmail.email.toLowerCase();
      if (!isPurePrefill) return true;
    }
    if (formDraft.pushEnabled !== s.oplLinkPush.enabled) return true;
    for (const t of s.oplLinkPush.targets) {
      const curEnabled = formDraft.targetEnabled[t.id] ?? t.enabled;
      if (curEnabled !== t.enabled) return true;
    }
    if (formDraft.webhookEnabled !== s.webhook.enabled) return true;
    if (formDraft.webhookUrl.trim().length > 0) return true;
    if (formDraft.clearWebhookUrl) return true;
    return false;
  };

  const syncDraftFromDom = (): void => {
    if (!formDraft) return;
    const form = document.getElementById("alert-settings-form") as HTMLFormElement | null;
    if (!form) return;
    const fd = new FormData(form);
    formDraft.enabled = fd.get("enabled") === "on";
    formDraft.notifyOnDegraded = fd.get("notifyOnDegraded") === "on";
    formDraft.notifyOnRecovery = fd.get("notifyOnRecovery") === "on";
    formDraft.minTier = (fd.get("minTier") as ServiceTier) ?? formDraft.minTier;
    formDraft.cooldownMinutes = Number(fd.get("cooldownMinutes") ?? formDraft.cooldownMinutes);
    formDraft.emailEnabled = fd.get("emailEnabled") === "on";
    formDraft.fromName = String(fd.get("fromName") ?? "");
    formDraft.fromAddress = String(fd.get("fromAddress") ?? "");
    formDraft.recipientsText = String(fd.get("recipients") ?? "");
    formDraft.pushEnabled = fd.get("pushEnabled") === "on";
    formDraft.webhookEnabled = fd.get("webhookEnabled") === "on";
    formDraft.webhookUrl = String(fd.get("webhookUrl") ?? "");
    formDraft.clearWebhookUrl = fd.get("clearWebhookUrl") === "on";

    deps.appRoot.querySelectorAll<HTMLInputElement>(".push-target-enabled").forEach((el) => {
      if (el.dataset.id) {
        formDraft!.targetEnabled[el.dataset.id] = el.checked;
      }
    });
  };

  const updateUnsavedBarDom = (): void => {
    const bar = document.getElementById("alerts-unsaved-bar");
    if (!bar) return;
    bar.hidden = !hasUnsavedChanges();
  };

  const mergeFreshServerSettings = (
    nextSettings: AdminAlertsResponse["settings"],
    nextChannels: AdminAlertsResponse["channels"],
  ): void => {
    if (!alertsData) return;
    alertsData = { ...alertsData, settings: nextSettings, channels: nextChannels };
    if (formDraft) {
      for (const t of nextSettings.oplLinkPush.targets) {
        if (!(t.id in formDraft.targetEnabled)) {
          formDraft.targetEnabled[t.id] = t.enabled;
        }
      }
    } else {
      formDraft = buildInitialFormDraft(nextSettings, alertsData.suggestedEmail);
    }
  };

  const render = (): void => {
    const currentData = deps.getCurrentData();
    if (currentData) deps.renderAuthControls(currentData);
    document.title = pickLocale(INSTANCE_CONFIG.brand.alertsTitle, INSTANCE_CONFIG.brand.alertsTitleEn);

    if (!alertsData) {
      deps.appRoot.innerHTML = alertsNotice
        ? `<section class="section-card"><aside class="notice-bar notice-bar-warn" role="status" style="margin-bottom:0">${esc(localizeDynamicText(alertsNotice))}</aside></section>`
        : `<section class="section-card"><p class="banner-sub" style="margin:0">${esc(tr("加载中…", "Loading…"))}</p></section>`;
      return;
    }

    const { settings, channels, deliveries, suggestedEmail } = alertsData;
    if (!formDraft) {
      formDraft = buildInitialFormDraft(settings, suggestedEmail);
    }
    const draft = formDraft;
    const allTargets = settings.oplLinkPush.targets;
    const boundAccounts = settings.oplLinkPush.boundAccounts ?? [];
    const currentUserEmail = currentData?.user?.email?.trim().toLowerCase() ?? "";

    const targetRows =
      allTargets.length > 0
        ? allTargets
            .map((t) => {
              const markedRemoved = draftRemovedTargetIds.has(t.id);
              const isEnabled = draft.targetEnabled[t.id] ?? t.enabled;
              return `
          <div class="mini-item ${markedRemoved ? "is-pending-removal" : ""}">
            <div style="min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong>${esc(t.name)}</strong>
                <span class="badge badge-neutral">${esc(pushSourceLabel(t.source))}</span>
                ${markedRemoved ? `<span class="badge badge-warn">${esc(tr("待移除（保存后生效）", "Pending Removal (save to apply)"))}</span>` : ""}
              </div>
              <div class="resource-id-sub mono">${esc(t.tokenPreview)} · ${esc(t.sandbox ? "Sandbox" : tr("正式环境", "Production"))}${t.accountEmail ? ` · ${esc(t.accountEmail)}` : ""}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              ${
                markedRemoved
                  ? `<button type="button" class="btn btn-sm restore-target-btn" data-id="${esc(t.id)}">${esc(tr("撤销移除", "Undo"))}</button>`
                  : `<label style="font-size:0.78rem;display:flex;align-items:center;gap:4px;cursor:pointer">
                      <input type="checkbox" class="push-target-enabled" data-id="${esc(t.id)}" ${isEnabled ? "checked" : ""} /> ${esc(tr("启用", "Enable"))}
                    </label>
                    <button type="button" class="btn btn-sm remove-target-btn" data-id="${esc(t.id)}">${esc(tr("移除", "Remove"))}</button>`
              }
            </div>
          </div>`;
            })
            .join("")
        : `<p class="banner-sub" style="margin:6px 0">${esc(tr("暂未绑定 OPL Link 手机端设备。推荐使用上方「方式 1：绑定 OPL Cloud 账号」自动同步，或用「方式 2：手机扫码」直连配对。", "No OPL Link mobile devices paired yet. Bind your OPL Cloud account above for automatic sync, or scan a pairing QR code from the mobile app."))}</p>`;

    const stagedManualHtml =
      draftNewTarget && draftNewTarget.apnsToken && draftNewTarget.publicKey
        ? `<div class="mini-item is-staged-addition" style="margin-top:8px">
            <div style="min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong>${esc(draftNewTarget.name)}</strong>
                <span class="badge badge-ok">${esc(tr("待新增（保存后生效）", "Staged Addition (save to apply)"))}</span>
              </div>
              <div class="resource-id-sub mono">${esc(draftNewTarget.apnsToken.slice(0, 12))}… · ${esc(draftNewTarget.sandbox ? "Sandbox" : tr("正式环境", "Production"))}</div>
            </div>
            <button type="button" id="clear-staged-target-btn" class="btn btn-sm">${esc(tr("取消暂存", "Clear"))}</button>
          </div>`
        : "";

    const boundAccountRows =
      boundAccounts.length > 0
        ? `<div class="mini-grid">${boundAccounts
            .map(
              (acc) => `
          <div class="mini-item">
            <div style="min-width:0">
              <strong class="mono">${esc(acc.email)}</strong>
              <div class="resource-id-sub">${
                acc.lastError
                  ? esc(localizeDynamicText(acc.lastError))
                  : (acc.deviceCount ?? 0) > 0
                    ? esc(
                        tr(
                          `已同步 ${acc.deviceCount} 台设备${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`,
                          `${acc.deviceCount} device(s) synced${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`,
                        ),
                      )
                    : esc(
                        tr(
                          `账号已授权连接 · 当前 0 台手机上报推送公钥（在 iPhone 端 OPL Link 登录该账号开启通知，或用右侧二维码直连）${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`,
                          `Account linked · 0 mobile push keys reported (enable notifications in OPL Link on iPhone, or pair directly via QR code)${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`,
                        ),
                      )
              }</div>
            </div>
            <button type="button" class="btn btn-sm unbind-account-btn" data-email="${esc(acc.email)}">${esc(tr("解绑", "Unbind"))}</button>
          </div>`,
            )
            .join("")}</div>`
        : `<p class="banner-sub" style="margin:0;font-size:0.78rem">${esc(tr("绑定你在 OPL Link 手机端登录的 OPL Cloud 账号后，系统将自动同步该账号下的推送设备公钥（立即生效）。", "Bind the OPL Cloud account signed into OPL Link mobile to automatically sync its E2EE push keys."))}</p>`;

    const deliveryEventLabel = (eventType: string): string => {
      if (eventType === "incident_open") return tr("异常触发", "Incident Opened");
      if (eventType === "incident_resolved") return tr("恢复通知", "Incident Resolved");
      return tr("通道测试", "Channel Test");
    };

    const failedDeliveriesCount = deliveries.filter((d) => d.status !== "sent").length;
    const filteredDeliveries = deliveries.filter((d) => {
      if (deliveryFilter === "failed") return d.status !== "sent";
      if (deliveryFilter === "email" || deliveryFilter === "opl_link_push" || deliveryFilter === "webhook") {
        return d.channel === deliveryFilter;
      }
      return true;
    });

    const deliveryFilterPillsHtml = `
      <div class="alerts-filter-pills" role="tablist" aria-label="${esc(tr("投递记录筛选", "Filter Delivery Logs"))}">
        <button type="button" class="btn btn-sm ${deliveryFilter === "all" ? "btn-toggle-active" : ""}" data-delivery-filter="all">${esc(tr(`全部 (${deliveries.length})`, `All (${deliveries.length})`))}</button>
        <button type="button" class="btn btn-sm ${deliveryFilter === "failed" ? "btn-toggle-active" : ""}" data-delivery-filter="failed">${esc(tr(`异常 / 跳过 (${failedDeliveriesCount})`, `Non-Sent (${failedDeliveriesCount})`))}</button>
        <button type="button" class="btn btn-sm ${deliveryFilter === "email" ? "btn-toggle-active" : ""}" data-delivery-filter="email">${esc(tr("邮件", "Email"))}</button>
        <button type="button" class="btn btn-sm ${deliveryFilter === "opl_link_push" ? "btn-toggle-active" : ""}" data-delivery-filter="opl_link_push">${esc(tr("手机推送", "Mobile Push"))}</button>
        <button type="button" class="btn btn-sm ${deliveryFilter === "webhook" ? "btn-toggle-active" : ""}" data-delivery-filter="webhook">Webhook</button>
      </div>
    `;

    const deliveryRows =
      filteredDeliveries.length > 0
        ? filteredDeliveries
            .map(
              (d) => `
          <tr>
            <th scope="row">${esc(fmtLocalTime(d.createdAt))}</th>
            <td data-label="${esc(tr("事件类型", "Event"))}">${esc(deliveryEventLabel(d.eventType))}</td>
            <td data-label="${esc(tr("投递通道", "Channel"))}">${esc(alertChannelLabel(d.channel))}</td>
            <td data-label="${esc(tr("接收目标", "Target"))}">${esc(localizeDynamicText(d.targetSummary))}</td>
            <td data-label="${esc(tr("状态", "Status"))}">${deliveryStatusBadge(d.status)}</td>
            <td data-label="${esc(tr("回执摘要", "Summary"))}">${esc(localizeDynamicText(d.detail))}</td>
          </tr>`,
            )
            .join("")
        : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">${esc(
            deliveries.length === 0
              ? tr("暂无投递记录，可点击上方任意通道右侧的「发送测试」验证链路", "No delivery logs yet. Use the Test button on any channel above to verify delivery.")
              : tr("当前筛选条件下暂无投递回执", "No delivery receipts match the active filter"),
          )}</td></tr>`;

    const currentRecipientsList = normalizeRecipientList(draft.recipientsText);
    let suggestedEmailHtml = "";
    if (suggestedEmail?.verified) {
      if (settings.email.recipients.length === 0 && currentRecipientsList.includes(suggestedEmail.email.toLowerCase())) {
        suggestedEmailHtml = `
          <div class="suggested-email-bar">
            <span>${esc(tr("已自动填入你在 OPL Cloud 验证过的通知邮箱：", "Prefilled your verified OPL Cloud notification email: "))}<strong>${esc(suggestedEmail.email)}</strong>${esc(tr("（勾选启用邮件通道并保存后生效）", " (enable the Email channel and save to activate)"))}</span>
          </div>`;
      } else if (!currentRecipientsList.includes(suggestedEmail.email.toLowerCase())) {
        suggestedEmailHtml = `
          <div class="suggested-email-bar">
            <span>${esc(tr("检测到你在 OPL Cloud 已验证的通知邮箱：", "Verified OPL Cloud notification email detected: "))}<strong>${esc(suggestedEmail.email)}</strong></span>
            <button type="button" id="apply-suggested-email-btn" class="btn btn-sm">${esc(tr("+ 一键填入收件列表", "+ Add to Recipients"))}</button>
          </div>`;
      } else {
        suggestedEmailHtml = `<p class="banner-sub" style="margin:6px 0 0;font-size:0.77rem">${esc(tr("当前收件列表已包含你的 OPL Cloud 认证通知邮箱", "Recipients list includes your verified OPL Cloud email"))} (<span class="mono">${esc(suggestedEmail.email)}</span>).</p>`;
      }
    } else {
      suggestedEmailHtml = `<p class="banner-sub" style="margin:6px 0 0;font-size:0.77rem">${esc(tr("提示：在 OIDC 身份提供商账号中心绑定并验证通知邮箱后，下次登录将自动带出。", "Tip: Verify a notification email in your OIDC account settings to prefill it automatically on next sign-in."))}</p>`;
    }

    const qrSectionHtml = activeQrBind
      ? `<div class="qr-bind-box">
          <div class="qr-svg-frame" aria-label="${esc(tr("OPL Link 扫码绑定二维码", "OPL Link QR Pairing Code"))}">
            ${renderSVG(activeQrBind.uri, { border: 2, pixelSize: 5, whiteColor: "#ffffff", blackColor: "#0f172a" })}
          </div>
          <div class="qr-bind-meta">
            <strong>${esc(tr("打开手机 OPL Link →「连接电脑 / 扫码」扫描左侧二维码", "Open OPL Link on iPhone → Scan QR Code"))}</strong>
            <span>${esc(
              tr(
                `单次有效，将于 ${fmtLocalTime(activeQrBind.expiresAt)} 过期；扫码后立即完成端到端加密推送配对。`,
                `Single-use code expires at ${fmtLocalTime(activeQrBind.expiresAt)}; scanning completes E2EE push pairing immediately.`,
              ),
            )}</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="copy-qr-uri-btn" class="btn btn-sm">${esc(tr("复制配对链接", "Copy Pairing URI"))}</button>
              <button type="button" id="close-qr-bind-btn" class="btn btn-sm">${esc(tr("收起二维码", "Close QR"))}</button>
            </div>
          </div>
        </div>`
      : `<p class="banner-sub" style="margin:0;font-size:0.78rem">${esc(tr("生成单次有效二维码后，使用 OPL Link 手机端扫码即可自动交换端到端加密公钥并立即绑定。", "Generate a one-time QR code and scan it from OPL Link mobile to exchange E2EE public keys and pair instantly."))}</p>`;

    const noticeToneCls =
      alertsNoticeTone === "warn"
        ? "notice-bar notice-bar-warn"
        : alertsNoticeTone === "ok"
          ? "notice-bar notice-bar-ok"
          : "notice-bar";

    const dirtyNow = hasUnsavedChanges();

    deps.appRoot.innerHTML = `
      <section class="section-card">
        <div class="region-header" style="padding:0 0 14px;margin-bottom:14px">
          <div class="region-title-wrap">
            <h2>${esc(tr("告警与通知中心", "Alerts & Notification Center"))}</h2>
            <p class="region-subtitle">${esc(tr("服务连续 2 个探测周期异常时自动触发，按业务优先级、冷却窗口通过邮件、OPL Link 端到端加密推送或 Webhook 投递", "Triggered after 2 consecutive failed probe cycles, routed by priority tier and cooldown across Email, OPL Link E2EE Push, and Webhooks"))}</p>
          </div>
          <button type="button" id="back-status-btn" class="btn">${esc(tr("← 返回服务与成本", "← Back to Services & Cost"))}</button>
        </div>

        ${alertsNotice ? `<div class="${noticeToneCls}" role="status">${esc(localizeDynamicText(alertsNotice))}</div>` : ""}

        <div class="alerts-kpi-grid">
          <article class="alerts-kpi-card">
            <div class="kpi-label"><span>${esc(tr("邮件通知通道", "Email Channel"))}</span><span class="badge ${channels.email.ready ? "badge-ok" : channels.email.provider !== "unconfigured" && !settings.email.enabled ? "badge-neutral" : "badge-warn"}">${esc(channels.email.ready ? tr("已就绪", "Ready") : channels.email.provider !== "unconfigured" && !settings.email.enabled ? tr("待启用", "Disabled") : tr("待完善", "Setup Needed"))}</span></div>
            <div class="kpi-sub">${esc(localizeDynamicText(channels.email.detail))}</div>
          </article>
          <article class="alerts-kpi-card">
            <div class="kpi-label"><span>${esc(tr("OPL Link 手机推送", "OPL Link Mobile Push"))}</span><span class="badge ${channels.oplLinkPush.ready ? "badge-ok" : "badge-neutral"}">${esc(channels.oplLinkPush.ready ? tr("已就绪", "Ready") : tr("待绑定设备", "No Device"))}</span></div>
            <div class="kpi-sub">${esc(localizeDynamicText(channels.oplLinkPush.detail))}</div>
          </article>
          <article class="alerts-kpi-card">
            <div class="kpi-label"><span>${esc(tr("Webhook 机器人", "Webhook Bot"))}</span><span class="badge ${channels.webhook.ready ? "badge-ok" : "badge-neutral"}">${esc(channels.webhook.ready ? tr("已就绪", "Ready") : tr("可选未启用", "Optional"))}</span></div>
            <div class="kpi-sub">${esc(localizeDynamicText(channels.webhook.detail))}</div>
          </article>
        </div>

        <form id="alert-settings-form" class="alerts-form">
          <div class="alerts-block">
            <h3>${esc(tr("全局触发与降噪策略", "Global Trigger & Deduplication Policy"))}</h3>
            <div class="alerts-row">
              <label class="check-field"><input type="checkbox" name="enabled" ${draft.enabled ? "checked" : ""} /> ${esc(tr("启用自动故障告警", "Enable automated incident alerts"))}</label>
              <label class="check-field"><input type="checkbox" name="notifyOnDegraded" ${draft.notifyOnDegraded ? "checked" : ""} /> ${esc(tr("性能波动（黄灯）也发送通知", "Notify on degraded performance (amber)"))}</label>
              <label class="check-field"><input type="checkbox" name="notifyOnRecovery" ${draft.notifyOnRecovery ? "checked" : ""} /> ${esc(tr("服务恢复正常后自动发送恢复回执", "Send recovery notifications when healthy"))}</label>
            </div>
            <div class="inline-form">
              <label class="field">
                ${esc(tr("告警覆盖范围", "Priority Scope"))}
                <select name="minTier" class="input-ctrl">
                  <option value="p0" ${draft.minTier === "p0" ? "selected" : ""}>${esc(tr("仅 P0 核心生产（身份 / 网关 / 工作区）", "P0 Core Production Only (Identity / Gateway / Workspace)"))}</option>
                  <option value="p1" ${draft.minTier === "p1" ? "selected" : ""}>${esc(tr("P0 + P1（核心 + 云端邮箱 / 分发 / 异地冷备）", "P0 + P1 (Core + MailX / Mirror / Offsite Backups)"))}</option>
                  <option value="p2" ${draft.minTier === "p2" ? "selected" : ""}>${esc(tr("全量 P0 + P1 + P2（含远控转发与 CI 执行池）", "All P0 + P1 + P2 (incl. Relays & CI Runners)"))}</option>
                </select>
              </label>
              <label class="field">
                ${esc(tr("同一服务重复通知冷却 (分钟)", "Per-Service Cooldown (minutes)"))}
                <input name="cooldownMinutes" class="input-ctrl" type="number" min="5" max="1440" value="${draft.cooldownMinutes}" />
              </label>
            </div>
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
              <label class="check-field"><input type="checkbox" name="emailEnabled" ${draft.emailEnabled ? "checked" : ""} /> <strong>${esc(tr("邮件通知通道", "Email Notifications"))}</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="email">${esc(tr("发送测试邮件", "Send Test Email"))}</button>
            </div>
            <div class="inline-form">
              <label class="field">${esc(tr("发件人显示名称", "Sender Display Name"))}<input name="fromName" class="input-ctrl input-wide" value="${esc(draft.fromName)}" /></label>
              <label class="field">${esc(tr("发件人地址（需已通过域名验证）", "Sender Address (verified domain)"))}<input name="fromAddress" class="input-ctrl input-wide" value="${esc(draft.fromAddress)}" /></label>
            </div>
            <label class="field" style="margin-top:10px">
              ${esc(tr("收件邮箱（多个地址请用英文逗号分隔）", "Recipient Emails (comma-separated)"))}
              <input id="email-recipients-input" name="recipients" class="input-ctrl input-full" value="${esc(draft.recipientsText)}" placeholder="${esc(tr("例如：name@example.com, backup@example.com", "e.g. name@example.com, backup@example.com"))}" />
            </label>
            ${suggestedEmailHtml}
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
              <label class="check-field"><input type="checkbox" name="pushEnabled" ${draft.pushEnabled ? "checked" : ""} /> <strong>${esc(tr("OPL Link 手机端推送（APNs + HPKE 端到端加密）", "OPL Link Mobile Push (APNs + HPKE E2EE)"))}</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="opl_link_push">${esc(tr("发送测试推送", "Send Test Push"))}</button>
            </div>

            <div class="opl-link-bind-grid">
              <div class="bind-panel">
                <div class="bind-panel-head">
                  <strong>${esc(tr("方式 1：绑定 OPL Cloud 账号（推荐 · 立即同步）", "Method 1: Bind OPL Cloud Account (Recommended)"))}</strong>
                  ${boundAccounts.length > 0 ? `<button type="button" id="sync-accounts-btn" class="btn btn-sm">${esc(tr("刷新设备列表", "Refresh Devices"))}</button>` : `<span class="badge badge-ok">${esc(tr("自动同步", "Auto Sync"))}</span>`}
                </div>
                <div class="bind-panel-action">
                  <input id="bind-account-email" class="input-ctrl" style="flex:1 1 160px;min-width:0" type="email" value="${esc(currentUserEmail)}" placeholder="${esc(tr("输入 OPL Cloud 登录邮箱", "Enter OPL Cloud email"))}" />
                  <button type="button" id="bind-account-btn" class="btn btn-primary btn-sm">${esc(tr("绑定并同步", "Bind & Sync"))}</button>
                </div>
                <div class="bind-panel-body">${boundAccountRows}</div>
              </div>

              <div class="bind-panel">
                <div class="bind-panel-head">
                  <strong>${esc(tr("方式 2：OPL Link 手机扫码直连（立即生效）", "Method 2: Scan QR with OPL Link Mobile"))}</strong>
                  <span class="badge badge-neutral">${esc(tr("HPKE 端到端", "HPKE E2EE"))}</span>
                </div>
                <div class="bind-panel-action">
                  <button type="button" id="start-qr-bind-btn" class="btn btn-sm">${esc(activeQrBind ? tr("重新生成二维码", "Regenerate QR") : tr("生成绑定二维码", "Generate Pairing QR"))}</button>
                  <span class="bind-panel-action-hint">${esc(tr("单次有效 · 扫码自动交换公钥", "One-time code · auto key exchange"))}</span>
                </div>
                <div class="bind-panel-body">${qrSectionHtml}</div>
              </div>
            </div>

            <div class="mini-grid">${targetRows}</div>
            ${stagedManualHtml}

            <details class="advanced-details" ${draftNewTarget ? "open" : ""}>
              <summary>${esc(tr("高级调试：手工录入 APNs Token 与 X25519 公钥", "Advanced: Manually Enter APNs Token & X25519 Public Key"))}</summary>
              <div class="inline-form" style="margin-top:10px">
                <label class="field">${esc(tr("设备备注名", "Device Name"))}<input id="new-target-name" class="input-ctrl" value="${esc(draftNewTarget?.name ?? "iPhone")}" placeholder="${esc(tr("我的 iPhone", "My iPhone"))}" /></label>
                <label class="field">APNs Device Token (Hex)<input id="new-target-token" class="input-ctrl input-wide" value="${esc(draftNewTarget?.apnsToken ?? "")}" placeholder="${esc(tr("64 位十六进制", "64-char hex string"))}" /></label>
                <label class="field">${esc(tr("X25519 公钥 (Base64)", "X25519 Public Key (Base64)"))}<input id="new-target-pub" class="input-ctrl input-wide" value="${esc(draftNewTarget?.publicKey ?? "")}" placeholder="${esc(tr("32 字节公钥 Base64", "32-byte Base64 public key"))}" /></label>
                <label class="check-field"><input id="new-target-sandbox" type="checkbox" ${draftNewTarget?.sandbox ? "checked" : ""} /> ${esc(tr("Sandbox 环境", "Sandbox Environment"))}</label>
                <button type="button" id="stage-manual-target-btn" class="btn btn-sm">${esc(tr("暂存至待保存列表", "Stage Device"))}</button>
              </div>
            </details>
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
              <label class="check-field"><input type="checkbox" name="webhookEnabled" ${draft.webhookEnabled ? "checked" : ""} /> <strong>${esc(tr("HTTPS Webhook 机器人（支持飞书自定义机器人）", "HTTPS Webhook Bot (Feishu / Custom JSON)"))}</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="webhook">${esc(tr("发送测试 Webhook", "Send Test Webhook"))}</button>
            </div>
            <div class="inline-form" style="align-items:center">
              <label class="field" style="flex:1 1 220px;min-width:0;max-width:100%">
                ${esc(tr("Webhook 地址", "Webhook URL"))} ${settings.webhook.hasUrl ? esc(tr(`（已保存：${settings.webhook.urlPreview}）`, `(Saved: ${settings.webhook.urlPreview})`)) : ""}
                <input name="webhookUrl" class="input-ctrl input-full" value="${esc(draft.webhookUrl)}" placeholder="${esc(settings.webhook.hasUrl ? tr("留空保持已保存地址不变，或输入新 URL 覆盖", "Leave blank to keep saved URL, or enter a new URL to replace") : "https://open.feishu.cn/open-apis/bot/v2/hook/...")}" />
              </label>
              ${settings.webhook.hasUrl ? `<label class="check-field"><input type="checkbox" name="clearWebhookUrl" ${draft.clearWebhookUrl ? "checked" : ""} /> ${esc(tr("清空已存地址", "Clear saved URL"))}</label>` : ""}
            </div>
          </div>

          <div class="alerts-form-footer">
            <button type="submit" class="btn btn-primary">${esc(tr("保存全部告警配置", "Save All Alert Settings"))}</button>
          </div>

          <div id="alerts-unsaved-bar" class="unsaved-save-bar" role="region" aria-label="${esc(tr("未保存更改提示", "Unsaved changes notice"))}" ${dirtyNow ? "" : "hidden"}>
            <div class="unsaved-save-copy">
              <span class="status-dot status-degraded"></span>
              <span>${esc(tr("当前页面有尚未保存的告警策略或设备开关更改", "You have unsaved alert policy or device toggle changes"))}</span>
            </div>
            <div class="unsaved-save-actions">
              <button type="button" id="discard-alerts-draft-btn" class="btn btn-sm">${esc(tr("放弃更改", "Discard"))}</button>
              <button type="submit" class="btn btn-primary btn-sm">${esc(tr("立即保存生效", "Save Changes"))}</button>
            </div>
          </div>
        </form>
      </section>

      <section class="section-card">
        <div class="alerts-deliveries-head">
          <h2>${esc(tr("最近告警投递回执（近 30 条）", "Recent Alert Deliveries (Last 30)"))}</h2>
          ${deliveryFilterPillsHtml}
        </div>
        <div class="table-wrapper" tabindex="0">
          <table class="billing-table">
            <thead><tr><th>${esc(tr("投递时间", "Time"))}</th><th>${esc(tr("事件类型", "Event"))}</th><th>${esc(tr("投递通道", "Channel"))}</th><th>${esc(tr("接收目标", "Target"))}</th><th>${esc(tr("状态", "Status"))}</th><th>${esc(tr("回执摘要", "Receipt Summary"))}</th></tr></thead>
            <tbody>${deliveryRows}</tbody>
          </table>
        </div>
      </section>
    `;

    const form = document.getElementById("alert-settings-form") as HTMLFormElement | null;
    form?.addEventListener("input", () => {
      syncDraftFromDom();
      updateUnsavedBarDom();
    });
    form?.addEventListener("change", () => {
      syncDraftFromDom();
      updateUnsavedBarDom();
    });

    document.getElementById("discard-alerts-draft-btn")?.addEventListener("click", () => {
      if (!alertsData) return;
      formDraft = buildInitialFormDraft(alertsData.settings, alertsData.suggestedEmail);
      draftNewTarget = null;
      draftRemovedTargetIds = new Set<string>();
      alertsNotice = tr("已恢复为上次保存的告警配置。", "Reverted to last saved alert configuration.");
      alertsNoticeTone = "info";
      render();
    });

    document.getElementById("back-status-btn")?.addEventListener("click", () => {
      deps.navigateToView("status");
    });

    document.getElementById("apply-suggested-email-btn")?.addEventListener("click", () => {
      syncDraftFromDom();
      const input = document.getElementById("email-recipients-input") as HTMLInputElement | null;
      if (!input || !suggestedEmail?.email || !formDraft) return;
      const existing = normalizeRecipientList(input.value);
      if (!existing.includes(suggestedEmail.email.toLowerCase())) {
        existing.push(suggestedEmail.email);
        input.value = existing.join(", ");
        formDraft.recipientsText = input.value;
      }
      updateUnsavedBarDom();
      input.focus();
    });

    const redirectForSilentOidcSync = (): void => {
      alertsNotice = tr("正在通过 OPL Cloud 自动刷新设备同步授权…", "Refreshing device sync authorization via OPL Cloud…");
      alertsNoticeTone = "info";
      render();
      window.location.assign(`/auth/login?return_to=${encodeURIComponent("/alerts?oidc_synced=1")}`);
    };

    document.getElementById("bind-account-btn")?.addEventListener("click", async () => {
      syncDraftFromDom();
      const input = document.getElementById("bind-account-email") as HTMLInputElement | null;
      const email = input?.value.trim() ?? "";
      if (!email) return;
      const resp = await fetch("/api/admin/alerts/opl-link/bind-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const res = (await resp.json()) as {
        ok?: boolean;
        syncedCount?: number;
        needsOidcRefresh?: boolean;
        warning?: string;
        error?: string;
        settings?: AdminAlertsResponse["settings"];
        channels?: AdminAlertsResponse["channels"];
      };
      if (resp.ok && res.needsOidcRefresh) {
        redirectForSilentOidcSync();
        return;
      }
      if (resp.ok && res.settings && res.channels) {
        mergeFreshServerSettings(res.settings, res.channels);
        alertsNotice = res.warning
          ? tr(`已绑定 OPL Cloud 账号 ${email}（${res.warning}）`, `Bound OPL Cloud account ${email} (${localizeDynamicText(res.warning)})`)
          : (res.syncedCount ?? 0) > 0
            ? tr(`已绑定 OPL Cloud 账号 ${email}，自动同步到 ${res.syncedCount} 台推送设备。`, `Bound OPL Cloud account ${email}; synced ${res.syncedCount} push device(s).`)
            : tr(
                `已绑定并授权连接 OPL Cloud 账号 ${email}（当前该账号下暂无手机上报推送公钥，请在 iPhone 端 OPL Link 登录开启通知，或使用右侧二维码直连）。`,
                `Bound OPL Cloud account ${email} (no mobile push keys reported yet; enable notifications in OPL Link on iPhone or pair via QR code).`,
              );
        alertsNoticeTone = res.warning ? "warn" : "ok";
      } else {
        alertsNotice = tr(`绑定账号失败：${res.error ?? `HTTP ${resp.status}`}`, `Failed to bind account: ${localizeDynamicText(res.error) || `HTTP ${resp.status}`}`);
        alertsNoticeTone = "warn";
      }
      render();
    });

    document.getElementById("sync-accounts-btn")?.addEventListener("click", async () => {
      syncDraftFromDom();
      const resp = await fetch("/api/admin/alerts/opl-link/sync", { method: "POST" });
      const res = (await resp.json()) as {
        ok?: boolean;
        syncedAccounts?: number;
        totalSyncedDevices?: number;
        needsOidcRefresh?: boolean;
        warnings?: string[];
        message?: string;
        settings?: AdminAlertsResponse["settings"];
        channels?: AdminAlertsResponse["channels"];
      };
      if (res.needsOidcRefresh || resp.status === 409) {
        redirectForSilentOidcSync();
        return;
      }
      if (resp.ok && res.settings && res.channels) {
        mergeFreshServerSettings(res.settings, res.channels);
        alertsNotice =
          res.warnings && res.warnings.length > 0
            ? tr(
                `设备列表已刷新（共 ${res.totalSyncedDevices ?? 0} 台）：${res.warnings.join("；")}`,
                `Device list refreshed (${res.totalSyncedDevices ?? 0} total): ${res.warnings.map((w) => localizeDynamicText(w)).join("; ")}`,
              )
            : (res.totalSyncedDevices ?? 0) > 0
              ? tr(
                  `已同步 ${res.syncedAccounts ?? 0} 个 OPL Cloud 账号，共 ${res.totalSyncedDevices} 台活跃设备。`,
                  `Synced ${res.syncedAccounts ?? 0} OPL Cloud account(s) across ${res.totalSyncedDevices} active device(s).`,
                )
              : tr(
                  "已完成 OPL Cloud 账号同步（当前账号下暂无手机上报推送设备）。",
                  "OPL Cloud account sync complete (no mobile push devices reported yet).",
                );
        alertsNoticeTone = res.warnings && res.warnings.length > 0 ? "warn" : "ok";
      } else {
        alertsNotice = localizeDynamicText(res.message) || tr(`刷新设备失败 (HTTP ${resp.status})`, `Failed to refresh devices (HTTP ${resp.status})`);
        alertsNoticeTone = "warn";
      }
      render();
    });

    deps.appRoot.querySelectorAll<HTMLButtonElement>(".unbind-account-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        syncDraftFromDom();
        const email = btn.dataset.email ?? "";
        const resp = await fetch("/api/admin/alerts/opl-link/account", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        const res = (await resp.json()) as {
          settings?: AdminAlertsResponse["settings"];
          channels?: AdminAlertsResponse["channels"];
        };
        if (resp.ok && res.settings && res.channels) {
          mergeFreshServerSettings(res.settings, res.channels);
          alertsNotice = tr(`已解绑 OPL Cloud 账号 ${email}。`, `Unbound OPL Cloud account ${email}.`);
          alertsNoticeTone = "info";
        }
        render();
      });
    });

    document.getElementById("start-qr-bind-btn")?.addEventListener("click", async () => {
      syncDraftFromDom();
      stopPolling();
      const resp = await fetch("/api/admin/alerts/opl-link/qr-bind", { method: "POST" });
      if (!resp.ok) {
        alertsNotice = tr(`生成扫码配对二维码失败 (HTTP ${resp.status})`, `Failed to generate pairing QR code (HTTP ${resp.status})`);
        alertsNoticeTone = "warn";
        render();
        return;
      }
      const created = (await resp.json()) as { pollKey: string; uri: string; expiresAt: string };
      activeQrBind = created;
      alertsNotice = tr("配对二维码已生成，请使用手机 OPL Link 扫描完成绑定。", "Pairing QR generated; scan it from OPL Link mobile to bind.");
      alertsNoticeTone = "info";
      render();
      qrPollTimer = window.setInterval(async () => {
        if (!activeQrBind || deps.getCurrentView() !== "alerts") {
          stopPolling();
          return;
        }
        try {
          const stResp = await fetch(
            `/api/admin/alerts/opl-link/qr-bind/status?key=${encodeURIComponent(activeQrBind.pollKey)}`,
            { cache: "no-store" },
          );
          if (!stResp.ok) return;
          const st = (await stResp.json()) as { status: string; deviceName?: string };
          if (st.status === "completed") {
            stopPolling();
            activeQrBind = null;
            alertsNotice = tr(
              `手机扫码配对成功：${st.deviceName ?? "OPL Link 设备"} 已立即启用。`,
              `Mobile QR pairing succeeded: ${st.deviceName ?? "OPL Link device"} is now enabled.`,
            );
            alertsNoticeTone = "ok";
            await load({ preserveDraft: true, keepNotice: true });
          } else if (st.status === "expired") {
            stopPolling();
            activeQrBind = null;
            alertsNotice = tr(
              "配对二维码已超时失效，可点击「生成绑定二维码」重新获取。",
              "Pairing QR code expired. Click Generate Pairing QR to issue a new code.",
            );
            alertsNoticeTone = "warn";
            render();
          }
        } catch {
          // Retry silently on next poll tick
        }
      }, 2000);
    });

    document.getElementById("copy-qr-uri-btn")?.addEventListener("click", async () => {
      if (!activeQrBind) return;
      syncDraftFromDom();
      try {
        await navigator.clipboard.writeText(activeQrBind.uri);
        alertsNotice = tr(
          "已复制配对链接，可在手机 OPL Link 扫码页选择「粘贴配对内容」。",
          "Copied pairing URI to clipboard; paste it in the OPL Link mobile pairing screen.",
        );
        alertsNoticeTone = "ok";
        render();
      } catch {
        alertsNotice = activeQrBind.uri;
        alertsNoticeTone = "info";
        render();
      }
    });

    document.getElementById("close-qr-bind-btn")?.addEventListener("click", () => {
      syncDraftFromDom();
      stopPolling();
      activeQrBind = null;
      render();
    });

    document.getElementById("stage-manual-target-btn")?.addEventListener("click", () => {
      syncDraftFromDom();
      const nName = (document.getElementById("new-target-name") as HTMLInputElement)?.value.trim() || "iPhone";
      const nToken = (document.getElementById("new-target-token") as HTMLInputElement)?.value.trim() || "";
      const nPub = (document.getElementById("new-target-pub") as HTMLInputElement)?.value.trim() || "";
      const nSandbox = Boolean((document.getElementById("new-target-sandbox") as HTMLInputElement)?.checked);
      draftNewTarget = { name: nName, apnsToken: nToken, publicKey: nPub, sandbox: nSandbox };
      if (nToken && nPub) {
        alertsNotice = tr(
          `已暂存手工设备「${nName}」，点击「保存全部告警配置」后正式写入。`,
          `Staged manual device "${nName}"; click Save All Alert Settings to persist.`,
        );
        alertsNoticeTone = "info";
      } else {
        alertsNotice = tr(
          "请填写完整的 64 位 APNs Token 与 Base64 公钥。",
          "Please provide both a valid 64-char APNs token and Base64 public key.",
        );
        alertsNoticeTone = "warn";
      }
      render();
    });

    document.getElementById("clear-staged-target-btn")?.addEventListener("click", () => {
      syncDraftFromDom();
      draftNewTarget = null;
      render();
    });

    deps.appRoot.querySelectorAll<HTMLButtonElement>(".remove-target-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDraftFromDom();
        draftRemovedTargetIds.add(btn.dataset.id!);
        render();
      });
    });

    deps.appRoot.querySelectorAll<HTMLButtonElement>(".restore-target-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDraftFromDom();
        draftRemovedTargetIds.delete(btn.dataset.id!);
        render();
      });
    });

    const persistDraftToServer = async (silentSuccess = false): Promise<boolean> => {
      syncDraftFromDom();
      if (!formDraft || !alertsData) return false;
      const currentTargets = alertsData.settings.oplLinkPush.targets;
      const targets: Array<Record<string, unknown>> = currentTargets
        .filter((t) => !draftRemovedTargetIds.has(t.id))
        .map((t) => ({
          id: t.id,
          name: t.name,
          sandbox: t.sandbox,
          enabled: formDraft!.targetEnabled[t.id] ?? t.enabled,
          source: t.source,
          accountEmail: t.accountEmail,
        }));

      const nName = (document.getElementById("new-target-name") as HTMLInputElement | null)?.value.trim() ?? draftNewTarget?.name ?? "";
      const nToken = (document.getElementById("new-target-token") as HTMLInputElement | null)?.value.trim() ?? draftNewTarget?.apnsToken ?? "";
      const nPub = (document.getElementById("new-target-pub") as HTMLInputElement | null)?.value.trim() ?? draftNewTarget?.publicKey ?? "";
      const nSandbox = (document.getElementById("new-target-sandbox") as HTMLInputElement | null)?.checked ?? draftNewTarget?.sandbox ?? false;
      if (nToken && nPub) {
        targets.push({
          id: `ios-${Date.now().toString(36)}`,
          name: nName || "iPhone",
          apnsToken: nToken,
          publicKey: nPub,
          sandbox: Boolean(nSandbox),
          enabled: true,
          source: "manual",
        });
      }

      const body = {
        enabled: formDraft.enabled,
        minTier: formDraft.minTier,
        notifyOnDegraded: formDraft.notifyOnDegraded,
        notifyOnRecovery: formDraft.notifyOnRecovery,
        cooldownMinutes: Number(formDraft.cooldownMinutes || 60),
        email: {
          enabled: formDraft.emailEnabled,
          fromName: formDraft.fromName.trim(),
          fromAddress: formDraft.fromAddress.trim(),
          recipients: formDraft.recipientsText
            .split(/[,;\s]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
        oplLinkPush: {
          enabled: formDraft.pushEnabled,
          targets,
        },
        webhook: {
          enabled: formDraft.webhookEnabled,
          url: formDraft.webhookUrl.trim(),
          clearUrl: formDraft.clearWebhookUrl,
        },
      };

      const resp = await fetch("/api/admin/alerts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        alertsNotice = tr(`保存配置失败 (HTTP ${resp.status})`, `Failed to save settings (HTTP ${resp.status})`);
        alertsNoticeTone = "warn";
        return false;
      }
      const updated = (await resp.json()) as {
        settings: AdminAlertsResponse["settings"];
        channels: AdminAlertsResponse["channels"];
        suggestedEmail?: AdminAlertsResponse["suggestedEmail"];
      };
      const nextSuggested = updated.suggestedEmail ?? alertsData.suggestedEmail;
      alertsData = {
        settings: updated.settings,
        channels: updated.channels,
        deliveries: alertsData.deliveries ?? [],
        suggestedEmail: nextSuggested,
      };
      formDraft = buildInitialFormDraft(updated.settings, nextSuggested);
      draftNewTarget = null;
      draftRemovedTargetIds = new Set<string>();
      if (!silentSuccess) {
        alertsNotice = tr("告警策略与通知通道配置已保存生效。", "Alert policies and notification channel settings saved.");
        alertsNoticeTone = "ok";
      }
      return true;
    };

    deps.appRoot.querySelectorAll<HTMLButtonElement>("[data-delivery-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDraftFromDom();
        const next = (btn.dataset.deliveryFilter as DeliveryFilterKey) || "all";
        if (next !== deliveryFilter) {
          deliveryFilter = next;
          render();
        }
      });
    });

    deps.appRoot.querySelectorAll<HTMLButtonElement>(".test-channel-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        syncDraftFromDom();
        btn.disabled = true;
        const prev = btn.textContent;
        const autoSaved = hasUnsavedChanges();
        btn.textContent = autoSaved
          ? tr("保存并测试…", "Saving & Testing…")
          : tr("发送中…", "Sending…");
        try {
          if (autoSaved) {
            const savedOk = await persistDraftToServer(true);
            if (!savedOk) return;
          }
          const resp = await fetch("/api/admin/alerts/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channel: btn.dataset.channel }),
          });
          const res = (await resp.json()) as {
            results?: Array<{ channel: string; status: string; detail: string }>;
            deliveries?: AdminAlertsResponse["deliveries"];
            message?: string;
          };
          if (res.deliveries && alertsData) alertsData.deliveries = res.deliveries;
          const items = res.results ?? [];
          const savePrefix = autoSaved ? tr("已自动保存最新更改 · ", "Auto-saved latest edits · ") : "";
          if (items.length > 0) {
            alertsNotice =
              savePrefix +
              items
                .map((r) => `${alertChannelLabel(r.channel)} · ${deliveryStatusMeta(r.status).label}: ${localizeDynamicText(r.detail)}`)
                .join(tr("；", "; "));
            alertsNoticeTone = items.every((r) => r.status === "sent") ? "ok" : "warn";
          } else {
            alertsNotice =
              savePrefix +
              (localizeDynamicText(res.message) ||
                tr(`测试请求已完成 (HTTP ${resp.status})`, `Test request completed (HTTP ${resp.status})`));
            alertsNoticeTone = resp.ok ? "info" : "warn";
          }
        } finally {
          btn.disabled = false;
          btn.textContent = prev;
          render();
        }
      });
    });

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await persistDraftToServer(false);
      render();
    });
  };

  const load = async (opts: { preserveDraft?: boolean; keepNotice?: boolean } = {}): Promise<void> => {
    const currentData = deps.getCurrentData();
    if (currentData) deps.renderAuthControls(currentData);
    if (!opts.preserveDraft) {
      deps.appRoot.innerHTML = `<section class="section-card"><p class="banner-sub" style="margin:0">${esc(tr("正在读取告警通道与投递回执…", "Loading alert channels and delivery logs…"))}</p></section>`;
    }
    const resp = await fetch("/api/admin/alerts", { cache: "no-store" });
    if (!resp.ok) {
      alertsData = null;
      const errBody = (await resp.json().catch(() => null)) as { message?: string } | null;
      alertsNotice = localizeDynamicText(errBody?.message) || tr(`读取告警配置失败 (HTTP ${resp.status})`, `Failed to load alert settings (HTTP ${resp.status})`);
      alertsNoticeTone = "warn";
      render();
      return;
    }
    if (!opts.keepNotice) {
      alertsNotice = "";
      alertsNoticeTone = "info";
    }
    const fresh = (await resp.json()) as AdminAlertsResponse;
    alertsData = fresh;
    const params = new URLSearchParams(window.location.search);
    if (params.get("oidc_synced") === "1") {
      params.delete("oidc_synced");
      const cleanSearch = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}`);
      const accs = fresh.settings.oplLinkPush.boundAccounts ?? [];
      const errAcc = accs.find((a) => a.lastError);
      if (errAcc?.lastError) {
        alertsNotice = tr(
          `OPL Cloud 授权已刷新，但同步提示：${errAcc.lastError}`,
          `OPL Cloud authorization refreshed with notice: ${localizeDynamicText(errAcc.lastError)}`,
        );
        alertsNoticeTone = "warn";
      } else if (accs.length > 0) {
        const cloudDevs = fresh.settings.oplLinkPush.targets.filter((t) => t.source === "opl_cloud").length;
        alertsNotice =
          cloudDevs > 0
            ? tr(
                `已通过 OPL Cloud 自动刷新授权，成功同步 ${cloudDevs} 台手机推送设备。`,
                `Refreshed OPL Cloud authorization and synced ${cloudDevs} mobile push device(s).`,
              )
            : tr(
                "已通过 OPL Cloud 完成账号授权连接（当前账号下暂无手机上报推送设备；可在 iPhone 端 OPL Link 登录开启通知，或用下方二维码直连）。",
                "Linked OPL Cloud account (no mobile push devices reported yet; enable notifications in OPL Link on iPhone or pair via QR code below).",
              );
        alertsNoticeTone = "ok";
      }
    }
    if (opts.preserveDraft && formDraft) {
      for (const t of fresh.settings.oplLinkPush.targets) {
        if (!(t.id in formDraft.targetEnabled)) {
          formDraft.targetEnabled[t.id] = t.enabled;
        }
      }
    } else {
      formDraft = buildInitialFormDraft(fresh.settings, fresh.suggestedEmail);
      draftRemovedTargetIds = new Set<string>();
      draftNewTarget = null;
    }
    render();
  };

  return {
    load: () => load(),
    render,
    stopPolling,
    reset,
    hasData: () => alertsData !== null,
    hasUnsavedChanges,
  };
}
