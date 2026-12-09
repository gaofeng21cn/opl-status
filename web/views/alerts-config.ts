import { renderSVG } from "uqr";
import {
  alertChannelLabel,
  deliveryStatusBadge,
  deliveryStatusMeta,
  esc,
  fmtLocalTime,
} from "../shared/format.ts";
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
      return "OPL Cloud 账号同步";
    case "qr_bind":
      return "手机扫码绑定";
    case "ingest":
      return "宿主机同步";
    default:
      return "手工录入";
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
  let alertsData: AdminAlertsResponse | null = null;
  let formDraft: AlertsFormDraft | null = null;
  let alertsNotice = "";
  let alertsNoticeTone: "info" | "ok" | "warn" = "info";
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
      // Ignore pure suggestedEmail prefill until user enables email or edits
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
    document.title = "告警与通知 · Status · One Person Lab";

    if (!alertsData) {
      deps.appRoot.innerHTML = alertsNotice
        ? `<section class="section-card"><aside class="notice-bar notice-bar-warn" role="status" style="margin-bottom:0">${esc(alertsNotice)}</aside></section>`
        : `<section class="section-card"><p class="banner-sub" style="margin:0">加载中…</p></section>`;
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
                ${markedRemoved ? `<span class="badge badge-warn">待移除（保存后生效）</span>` : ""}
              </div>
              <div class="resource-id-sub mono">${esc(t.tokenPreview)} · ${t.sandbox ? "Sandbox" : "正式环境"}${t.accountEmail ? ` · ${esc(t.accountEmail)}` : ""}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              ${
                markedRemoved
                  ? `<button type="button" class="btn btn-sm restore-target-btn" data-id="${esc(t.id)}">撤销移除</button>`
                  : `<label style="font-size:0.78rem;display:flex;align-items:center;gap:4px;cursor:pointer">
                      <input type="checkbox" class="push-target-enabled" data-id="${esc(t.id)}" ${isEnabled ? "checked" : ""} /> 启用
                    </label>
                    <button type="button" class="btn btn-sm remove-target-btn" data-id="${esc(t.id)}">移除</button>`
              }
            </div>
          </div>`;
            })
            .join("")
        : `<p class="banner-sub" style="margin:6px 0">暂未绑定 OPL Link 手机端设备。推荐使用上方「方式 1：绑定 OPL Cloud 账号」自动同步，或用「方式 2：手机扫码」直连配对。</p>`;

    const stagedManualHtml =
      draftNewTarget && draftNewTarget.apnsToken && draftNewTarget.publicKey
        ? `<div class="mini-item is-staged-addition" style="margin-top:8px">
            <div style="min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong>${esc(draftNewTarget.name)}</strong>
                <span class="badge badge-ok">待新增（保存后生效）</span>
              </div>
              <div class="resource-id-sub mono">${esc(draftNewTarget.apnsToken.slice(0, 12))}… · ${draftNewTarget.sandbox ? "Sandbox" : "正式环境"}</div>
            </div>
            <button type="button" id="clear-staged-target-btn" class="btn btn-sm">取消暂存</button>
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
                  ? esc(acc.lastError)
                  : (acc.deviceCount ?? 0) > 0
                    ? `已同步 ${acc.deviceCount} 台设备${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`
                    : `账号已授权连接 · 当前 0 台手机上报推送公钥（在 iPhone 端 OPL Link 登录该账号开启通知，或用右侧二维码直连）${acc.lastSyncedAt ? ` · ${fmtLocalTime(acc.lastSyncedAt)}` : ""}`
              }</div>
            </div>
            <button type="button" class="btn btn-sm unbind-account-btn" data-email="${esc(acc.email)}">解绑</button>
          </div>`,
            )
            .join("")}</div>`
        : `<p class="banner-sub" style="margin:0;font-size:0.78rem">绑定你在 OPL Link 手机端登录的 OPL Cloud 账号后，系统将自动同步该账号下的推送设备公钥（立即生效）。</p>`;

    const deliveryRows =
      deliveries.length > 0
        ? deliveries
            .map(
              (d) => `
          <tr>
            <th scope="row">${esc(fmtLocalTime(d.createdAt))}</th>
            <td data-label="事件类型">${esc(d.eventType === "incident_open" ? "异常触发" : d.eventType === "incident_resolved" ? "恢复通知" : "通道测试")}</td>
            <td data-label="投递通道">${esc(alertChannelLabel(d.channel))}</td>
            <td data-label="接收目标">${esc(d.targetSummary)}</td>
            <td data-label="状态">${deliveryStatusBadge(d.status)}</td>
            <td data-label="回执摘要">${esc(d.detail)}</td>
          </tr>`,
            )
            .join("")
        : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">暂无投递记录，可点击上方任意通道右侧的「发送测试」验证链路</td></tr>`;

    const currentRecipientsList = normalizeRecipientList(draft.recipientsText);
    let suggestedEmailHtml = "";
    if (suggestedEmail?.verified) {
      if (settings.email.recipients.length === 0 && currentRecipientsList.includes(suggestedEmail.email.toLowerCase())) {
        suggestedEmailHtml = `
          <div class="suggested-email-bar">
            <span>已自动填入你在 OPL Cloud 验证过的通知邮箱：<strong>${esc(suggestedEmail.email)}</strong>（勾选启用邮件通道并保存后生效）</span>
          </div>`;
      } else if (!currentRecipientsList.includes(suggestedEmail.email.toLowerCase())) {
        suggestedEmailHtml = `
          <div class="suggested-email-bar">
            <span>检测到你在 OPL Cloud 已验证的通知邮箱：<strong>${esc(suggestedEmail.email)}</strong></span>
            <button type="button" id="apply-suggested-email-btn" class="btn btn-sm">+ 一键填入收件列表</button>
          </div>`;
      } else {
        suggestedEmailHtml = `<p class="banner-sub" style="margin:6px 0 0;font-size:0.77rem">当前收件列表已包含你的 OPL Cloud 认证通知邮箱（<span class="mono">${esc(suggestedEmail.email)}</span>）。</p>`;
      }
    } else {
      suggestedEmailHtml = `<p class="banner-sub" style="margin:6px 0 0;font-size:0.77rem">提示：在 OIDC 身份提供商账号中心绑定并验证通知邮箱后，下次登录将自动带出。</p>`;
    }

    const qrSectionHtml = activeQrBind
      ? `<div class="qr-bind-box">
          <div class="qr-svg-frame" aria-label="OPL Link 扫码绑定二维码">
            ${renderSVG(activeQrBind.uri, { border: 2, pixelSize: 5, whiteColor: "#ffffff", blackColor: "#0f172a" })}
          </div>
          <div class="qr-bind-meta">
            <strong>打开手机 OPL Link →「连接电脑 / 扫码」扫描左侧二维码</strong>
            <span>单次有效，将于 ${esc(fmtLocalTime(activeQrBind.expiresAt))} 过期；扫码后立即完成端到端加密推送配对。</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="copy-qr-uri-btn" class="btn btn-sm">复制配对链接</button>
              <button type="button" id="close-qr-bind-btn" class="btn btn-sm">收起二维码</button>
            </div>
          </div>
        </div>`
      : `<p class="banner-sub" style="margin:0;font-size:0.78rem">生成单次有效二维码后，使用 OPL Link 手机端扫码即可自动交换端到端加密公钥并立即绑定。</p>`;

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
            <h2>告警与通知中心</h2>
            <p class="region-subtitle">服务连续 2 个探测周期异常时自动触发，按业务优先级、冷却窗口通过邮件、OPL Link 端到端加密推送或 Webhook 投递</p>
          </div>
          <button type="button" id="back-status-btn" class="btn">← 返回服务与成本</button>
        </div>

        ${alertsNotice ? `<div class="${noticeToneCls}" role="status">${esc(alertsNotice)}</div>` : ""}

        <div class="kpi-grid" style="margin-bottom:16px">
          <article class="kpi-card">
            <div class="kpi-label"><span>邮件通知通道</span><span class="badge ${channels.email.ready ? "badge-ok" : channels.email.provider !== "unconfigured" && !settings.email.enabled ? "badge-neutral" : "badge-warn"}">${channels.email.ready ? "已就绪" : channels.email.provider !== "unconfigured" && !settings.email.enabled ? "待启用" : "待完善"}</span></div>
            <div class="kpi-sub">${esc(channels.email.detail)}</div>
          </article>
          <article class="kpi-card">
            <div class="kpi-label"><span>OPL Link 手机推送</span><span class="badge ${channels.oplLinkPush.ready ? "badge-ok" : "badge-neutral"}">${channels.oplLinkPush.ready ? "已就绪" : "待绑定设备"}</span></div>
            <div class="kpi-sub">${esc(channels.oplLinkPush.detail)}</div>
          </article>
          <article class="kpi-card">
            <div class="kpi-label"><span>Webhook 机器人</span><span class="badge ${channels.webhook.ready ? "badge-ok" : "badge-neutral"}">${channels.webhook.ready ? "已就绪" : "可选未启用"}</span></div>
            <div class="kpi-sub">${esc(channels.webhook.detail)}</div>
          </article>
        </div>

        <form id="alert-settings-form" class="alerts-form">
          <div class="alerts-block">
            <h3>全局触发与降噪策略</h3>
            <div class="alerts-row">
              <label class="check-field"><input type="checkbox" name="enabled" ${draft.enabled ? "checked" : ""} /> 启用自动故障告警</label>
              <label class="check-field"><input type="checkbox" name="notifyOnDegraded" ${draft.notifyOnDegraded ? "checked" : ""} /> 性能波动（黄灯）也发送通知</label>
              <label class="check-field"><input type="checkbox" name="notifyOnRecovery" ${draft.notifyOnRecovery ? "checked" : ""} /> 服务恢复正常后自动发送恢复回执</label>
            </div>
            <div class="inline-form">
              <label class="field">
                告警覆盖范围
                <select name="minTier" class="input-ctrl">
                  <option value="p0" ${draft.minTier === "p0" ? "selected" : ""}>仅 P0 核心生产（身份 / 网关 / 工作区）</option>
                  <option value="p1" ${draft.minTier === "p1" ? "selected" : ""}>P0 + P1（核心 + 云端邮箱 / 分发 / 异地冷备）</option>
                  <option value="p2" ${draft.minTier === "p2" ? "selected" : ""}>全量 P0 + P1 + P2（含远控转发与 CI 执行池）</option>
                </select>
              </label>
              <label class="field">
                同一服务重复通知冷却 (分钟)
                <input name="cooldownMinutes" class="input-ctrl" type="number" min="5" max="1440" value="${draft.cooldownMinutes}" />
              </label>
            </div>
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
              <label class="check-field"><input type="checkbox" name="emailEnabled" ${draft.emailEnabled ? "checked" : ""} /> <strong>邮件通知通道</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="email">发送测试邮件</button>
            </div>
            <div class="inline-form">
              <label class="field">发件人显示名称<input name="fromName" class="input-ctrl input-wide" value="${esc(draft.fromName)}" /></label>
              <label class="field">发件人地址（需已通过域名验证）<input name="fromAddress" class="input-ctrl input-wide" value="${esc(draft.fromAddress)}" /></label>
            </div>
            <label class="field" style="margin-top:10px">
              收件邮箱（多个地址请用英文逗号分隔）
              <input id="email-recipients-input" name="recipients" class="input-ctrl input-full" value="${esc(draft.recipientsText)}" placeholder="例如：name@example.com, backup@example.com" />
            </label>
            ${suggestedEmailHtml}
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
              <label class="check-field"><input type="checkbox" name="pushEnabled" ${draft.pushEnabled ? "checked" : ""} /> <strong>OPL Link 手机端推送（APNs + HPKE 端到端加密）</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="opl_link_push">发送测试推送</button>
            </div>

            <div class="opl-link-bind-grid">
              <div class="bind-panel">
                <div class="bind-panel-head">
                  <strong>方式 1：绑定 OPL Cloud 账号（推荐 · 立即同步）</strong>
                  ${boundAccounts.length > 0 ? `<button type="button" id="sync-accounts-btn" class="btn btn-sm">刷新设备列表</button>` : ""}
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                  <input id="bind-account-email" class="input-ctrl" style="flex:1 1 160px;min-width:0" type="email" value="${esc(currentUserEmail)}" placeholder="输入 OPL Cloud 登录邮箱" />
                  <button type="button" id="bind-account-btn" class="btn btn-primary btn-sm">绑定并同步</button>
                </div>
                ${boundAccountRows}
              </div>

              <div class="bind-panel">
                <div class="bind-panel-head">
                  <strong>方式 2：OPL Link 手机扫码直连（立即生效）</strong>
                  <button type="button" id="start-qr-bind-btn" class="btn btn-sm">${activeQrBind ? "重新生成二维码" : "生成绑定二维码"}</button>
                </div>
                ${qrSectionHtml}
              </div>
            </div>

            <div class="mini-grid">${targetRows}</div>
            ${stagedManualHtml}

            <details class="advanced-details" ${draftNewTarget ? "open" : ""}>
              <summary>高级调试：手工录入 APNs Token 与 X25519 公钥</summary>
              <div class="inline-form" style="margin-top:10px">
                <label class="field">设备备注名<input id="new-target-name" class="input-ctrl" value="${esc(draftNewTarget?.name ?? "iPhone")}" placeholder="我的 iPhone" /></label>
                <label class="field">APNs Device Token (Hex)<input id="new-target-token" class="input-ctrl input-wide" value="${esc(draftNewTarget?.apnsToken ?? "")}" placeholder="64 位十六进制" /></label>
                <label class="field">X25519 公钥 (Base64)<input id="new-target-pub" class="input-ctrl input-wide" value="${esc(draftNewTarget?.publicKey ?? "")}" placeholder="32 字节公钥 Base64" /></label>
                <label class="check-field"><input id="new-target-sandbox" type="checkbox" ${draftNewTarget?.sandbox ? "checked" : ""} /> Sandbox 环境</label>
                <button type="button" id="stage-manual-target-btn" class="btn btn-sm">暂存至待保存列表</button>
              </div>
            </details>
          </div>

          <div class="alerts-block">
            <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
              <label class="check-field"><input type="checkbox" name="webhookEnabled" ${draft.webhookEnabled ? "checked" : ""} /> <strong>HTTPS Webhook 机器人（支持飞书自定义机器人）</strong></label>
              <button type="button" class="btn btn-sm test-channel-btn" data-channel="webhook">发送测试 Webhook</button>
            </div>
            <div class="inline-form" style="align-items:center">
              <label class="field" style="flex:1;min-width:260px">
                Webhook 地址 ${settings.webhook.hasUrl ? `（已保存：${esc(settings.webhook.urlPreview)}）` : ""}
                <input name="webhookUrl" class="input-ctrl input-full" value="${esc(draft.webhookUrl)}" placeholder="${settings.webhook.hasUrl ? "留空保持已保存地址不变，或输入新 URL 覆盖" : "https://open.feishu.cn/open-apis/bot/v2/hook/..."}" />
              </label>
              ${settings.webhook.hasUrl ? `<label class="check-field"><input type="checkbox" name="clearWebhookUrl" ${draft.clearWebhookUrl ? "checked" : ""} /> 清空已存地址</label>` : ""}
            </div>
          </div>

          <div class="alerts-form-footer">
            <button type="submit" class="btn btn-primary">保存全部告警配置</button>
          </div>

          <div id="alerts-unsaved-bar" class="unsaved-save-bar" role="region" aria-label="未保存更改提示" ${dirtyNow ? "" : "hidden"}>
            <div class="unsaved-save-copy">
              <span class="status-dot status-degraded"></span>
              <span>当前页面有尚未保存的告警策略或设备开关更改</span>
            </div>
            <div class="unsaved-save-actions">
              <button type="button" id="discard-alerts-draft-btn" class="btn btn-sm">放弃更改</button>
              <button type="submit" class="btn btn-primary btn-sm">立即保存生效</button>
            </div>
          </div>
        </form>
      </section>

      <section class="section-card">
        <h2>最近告警投递回执（近 30 条）</h2>
        <div class="table-wrapper" tabindex="0">
          <table class="billing-table">
            <thead><tr><th>投递时间</th><th>事件类型</th><th>投递通道</th><th>接收目标</th><th>状态</th><th>回执摘要</th></tr></thead>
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
      alertsNotice = "已恢复为上次保存的告警配置。";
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
      alertsNotice = "正在通过 OPL Cloud 自动刷新设备同步授权…";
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
          ? `已绑定 OPL Cloud 账号 ${email}（${res.warning}）`
          : (res.syncedCount ?? 0) > 0
            ? `已绑定 OPL Cloud 账号 ${email}，自动同步到 ${res.syncedCount} 台推送设备。`
            : `已绑定并授权连接 OPL Cloud 账号 ${email}（当前该账号下暂无手机上报推送公钥，请在 iPhone 端 OPL Link 登录开启通知，或使用右侧二维码直连）。`;
        alertsNoticeTone = res.warning ? "warn" : "ok";
      } else {
        alertsNotice = `绑定账号失败：${res.error ?? `HTTP ${resp.status}`}`;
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
            ? `设备列表已刷新（共 ${res.totalSyncedDevices ?? 0} 台）：${res.warnings.join("；")}`
            : (res.totalSyncedDevices ?? 0) > 0
              ? `已同步 ${res.syncedAccounts ?? 0} 个 OPL Cloud 账号，共 ${res.totalSyncedDevices} 台活跃设备。`
              : `已完成 OPL Cloud 账号同步（当前账号下暂无手机上报推送设备）。`;
        alertsNoticeTone = res.warnings && res.warnings.length > 0 ? "warn" : "ok";
      } else {
        alertsNotice = res.message ?? `刷新设备失败 (HTTP ${resp.status})`;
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
          alertsNotice = `已解绑 OPL Cloud 账号 ${email}。`;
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
        alertsNotice = `生成扫码配对二维码失败 (HTTP ${resp.status})`;
        alertsNoticeTone = "warn";
        render();
        return;
      }
      const created = (await resp.json()) as { pollKey: string; uri: string; expiresAt: string };
      activeQrBind = created;
      alertsNotice = "配对二维码已生成，请使用手机 OPL Link 扫描完成绑定。";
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
            alertsNotice = `手机扫码配对成功：${st.deviceName ?? "OPL Link 设备"} 已立即启用。`;
            alertsNoticeTone = "ok";
            await load({ preserveDraft: true, keepNotice: true });
          } else if (st.status === "expired") {
            stopPolling();
            activeQrBind = null;
            alertsNotice = "配对二维码已超时失效，可点击「生成绑定二维码」重新获取。";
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
        alertsNotice = "已复制配对链接，可在手机 OPL Link 扫码页选择「粘贴配对内容」。";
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
        alertsNotice = `已暂存手工设备「${nName}」，点击「保存全部告警配置」后正式写入。`;
        alertsNoticeTone = "info";
      } else {
        alertsNotice = "请填写完整的 64 位 APNs Token 与 Base64 公钥。";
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

    deps.appRoot.querySelectorAll<HTMLButtonElement>(".test-channel-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        syncDraftFromDom();
        btn.disabled = true;
        const prev = btn.textContent;
        btn.textContent = "发送中…";
        try {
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
          if (items.length > 0) {
            alertsNotice = items
              .map((r) => `${alertChannelLabel(r.channel)} · ${deliveryStatusMeta(r.status).label}：${r.detail}`)
              .join("；");
            alertsNoticeTone = items.every((r) => r.status === "sent") ? "ok" : "warn";
          } else {
            alertsNotice = res.message ?? `测试请求已完成 (HTTP ${resp.status})`;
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
      syncDraftFromDom();
      if (!formDraft) return;

      const targets: Array<Record<string, unknown>> = settings.oplLinkPush.targets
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
      if (resp.ok) {
        const updated = (await resp.json()) as {
          settings: AdminAlertsResponse["settings"];
          channels: AdminAlertsResponse["channels"];
          suggestedEmail?: AdminAlertsResponse["suggestedEmail"];
        };
        const nextSuggested = updated.suggestedEmail ?? alertsData?.suggestedEmail;
        alertsData = {
          settings: updated.settings,
          channels: updated.channels,
          deliveries: alertsData?.deliveries ?? [],
          suggestedEmail: nextSuggested,
        };
        formDraft = buildInitialFormDraft(updated.settings, nextSuggested);
        draftNewTarget = null;
        draftRemovedTargetIds = new Set<string>();
        alertsNotice = "告警策略与通知通道配置已保存生效。";
        alertsNoticeTone = "ok";
      } else {
        alertsNotice = `保存配置失败 (HTTP ${resp.status})`;
        alertsNoticeTone = "warn";
      }
      render();
    });
  };

  const load = async (opts: { preserveDraft?: boolean; keepNotice?: boolean } = {}): Promise<void> => {
    const currentData = deps.getCurrentData();
    if (currentData) deps.renderAuthControls(currentData);
    if (!opts.preserveDraft) {
      deps.appRoot.innerHTML = `<section class="section-card"><p class="banner-sub" style="margin:0">正在读取告警通道与投递回执…</p></section>`;
    }
    const resp = await fetch("/api/admin/alerts", { cache: "no-store" });
    if (!resp.ok) {
      alertsData = null;
      const errBody = (await resp.json().catch(() => null)) as { message?: string } | null;
      alertsNotice = errBody?.message || `读取告警配置失败 (HTTP ${resp.status})`;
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
        alertsNotice = `OPL Cloud 授权已刷新，但同步提示：${errAcc.lastError}`;
        alertsNoticeTone = "warn";
      } else if (accs.length > 0) {
        const cloudDevs = fresh.settings.oplLinkPush.targets.filter((t) => t.source === "opl_cloud").length;
        alertsNotice =
          cloudDevs > 0
            ? `已通过 OPL Cloud 自动刷新授权，成功同步 ${cloudDevs} 台手机推送设备。`
            : `已通过 OPL Cloud 完成账号授权连接（当前账号下暂无手机上报推送设备；可在 iPhone 端 OPL Link 登录开启通知，或用下方二维码直连）。`;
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
