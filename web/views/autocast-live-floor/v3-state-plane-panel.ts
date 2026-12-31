import { CANONICAL_SURGICAL_ACTIONS_ORDER } from "./floor-sections.ts";
import { CANONICAL_SUB_ENGINES_ORDER } from "./floor-sections.ts";
import type {
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorStage,
  AutoCastLiveFloorWorkerPool,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastV3AccountEditionTelemetry,
  AutoCastV3DashboardSnapshot,
  AutoCastV3EditionTelemetry,
  AutoCastV3PreprodTask,
  AutoCastV3QuarantineRepairEvent,
  AutoCastV3SubEngineSummary,
  AutoCastView,
} from "../../../src/types.ts";
import { esc, fmtLocalTime } from "../../shared/format.ts";
import { getUiLocale, tr } from "../../shared/i18n.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "../autocast.ts";


import { infoTipHtml } from "./layout-state.ts";
import { enSafe, formatAgoSec, formatStopwatchSec, getActionUiMeta, humanizeInternalTerms, resolveAccountDisplay } from "./format-helpers.ts";
import { renderPlatformBadgeHtml, resolveXhsHoldLabel, sortPlatformIds } from "./platform-ui.ts";
import { buildQuarantineRepairChipHtml } from "./quarantine-panel.ts";
import { buildClusterComputeFenceSummaryHtml, parseEditionSemverTuple, compareEditionSemverTuple } from "./node-protocol-strip.ts";

export function buildV3StatePlanePanelHtml(
  ac: AutoCastView,
  lf: AutoCastStoredLiveFloorSnapshot,
  state: AutoCastPageState,
): string {
  const v3 = lf.v3Snapshot;
  if (!v3 || !v3.conservation_check) return "";
  const cc = v3.conservation_check;
  const tp = v3.throughput;
  const qCount = cc.quarantined_count;
  const activeAcctFilter = state.liveAccountFilter || null;

  const runtimeByAcct = new Map<string, AutoCastLiveFloorNodeAccountRuntime>();
  for (const n of lf.nodes || []) {
    for (const rt of n.accountsRuntime || []) {
      runtimeByAcct.set(rt.accountId, rt);
    }
  }

  const acctCardsHtml = Object.values(v3.accounts || {})
    .map((a) => {
      const disp = resolveAccountDisplay(ac, v3, a.account_id);
      const rt = runtimeByAcct.get(a.account_id);
      const ab = a.action_breakdown || {};
      const swapVid = Number(ab.swap_video || 0);
      const swapCov = Number(ab.swap_cover || 0);
      const swapCopy = Number(ab.swap_copy || 0);
      const swapCar = Number(ab.swap_carousel || 0);
      const pubNew = Number(ab.publish_new || 0);
      const repub = Number(ab.republish_deleted || 0);
      const acctAssetReady = Math.max(0, Number(a.asset_ready_count ?? 0));
      const publishableDenom = Math.max(0, a.total_active - acctAssetReady);
      const pct = publishableDenom > 0 ? Math.min(100, Math.round((a.aligned_count / publishableDenom) * 100)) : 100;
      const isSel = activeAcctFilter === a.account_id;

      const cpol = v3.overview?.accounts_meta?.[a.account_id]?.cooldown_policy;
      const nowMs = Date.now();
      const heldEntries: Array<[string, string]> = [];
      if (cpol?.enabled) {
        if (cpol.write_hold_until && Date.parse(String(cpol.write_hold_until)) > nowMs) {
          heldEntries.push(["write_hold", String(cpol.write_hold_until)]);
        }
        if (cpol.action_holds && typeof cpol.action_holds === "object") {
          for (const [hk, hv] of Object.entries(cpol.action_holds)) {
            if (typeof hv === "string" && Date.parse(hv) > nowMs) {
              heldEntries.push([hk, hv]);
            }
          }
        }
      }
      const hasCooldownHold = heldEntries.length > 0;
      const maxHoldUntil = hasCooldownHold
        ? heldEntries.reduce((best, [, u]) => (Date.parse(u) > Date.parse(best) ? u : best), heldEntries[0]![1])
        : "";
      const holdDateShort = maxHoldUntil ? maxHoldUntil.slice(5, 10) : "";
      const holdLabel = heldEntries.some(([k]) => k === "write_hold")
        ? tr(`全量冻结至 ${holdDateShort}`, `Write Hold → ${holdDateShort}`)
        : tr(`冷静期冻结至 ${holdDateShort}`, `Cooldown → ${holdDateShort}`);

      const rtBadge = rt && rt.stateKind === "running"
        ? `<span class="ac-lf-acct-rt-pill is-running"><i class="ac-lf-pulse-dot"></i>${esc(enSafe(rt.stateLabel, rt.stateLabelEn, rt.stateKind))}</span>`
        : hasCooldownHold
          ? `<span class="ac-lf-acct-rt-pill is-cooldown">${esc(holdLabel)}</span>`
          : rt
            ? `<span class="ac-lf-acct-rt-pill is-${esc(rt.stateKind)}">${esc(enSafe(rt.stateLabel, rt.stateLabelEn, rt.stateKind))}</span>`
            : a.warmup_daily_cap === 0
              ? `<span class="ac-lf-acct-rt-pill is-warmup">${esc(tr("养号静默期", "Warm-up"))}</span>`
              : `<span class="ac-lf-acct-rt-pill is-idle">${esc(tr("待命", "Standby"))}</span>`;

      const acctEd = v3.edition_telemetry?.accounts?.[a.account_id];
      const headEdStr = String(acctEd?.headTargetEdition || "").trim();
      const headCode = acctEd?.headTargetEditionCode || (headEdStr ? `Std ${headEdStr}` : "");
      const editionTags = (() => {
        if (!acctEd || !(acctEd.totalAnimations > 0) || !headCode) return "";
        const pills: string[] = [
          `<span class="ac-lf-mini-pill ${acctEd.vaultBelowHeadCount === 0 ? "is-edition-head" : "is-edition"} tabular">${esc(`${headCode} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations}`)}</span>`,
        ];
        const byEd = acctEd.vaultByEdition || {};
        const lowerEntries = Object.entries(byEd)
          .filter(([edKey, cnt]) => Number(cnt) > 0 && edKey !== headEdStr && `Std ${edKey}` !== headCode)
          .sort(([aKey], [bKey]) => bKey.localeCompare(aKey, undefined, { numeric: true }));
        for (const [edKey, cnt] of lowerEntries) {
          const lbl = edKey.startsWith("0.0") ? tr("待封存", "Unsealed") : `Std ${edKey}`;
          pills.push(`<span class="ac-lf-mini-pill is-edition tabular">${esc(`${lbl} ${cnt}`)}</span>`);
        }
        return pills.join("");
      })();

      const buildAud = Number(ab.build_audio || 0);
      const buildSrt = Number(ab.build_srt || 0);
      const buildVid = Number(ab.build_video || 0);
      const buildCov = Number(ab.build_cover || 0);
      const buildStageSum = buildAud + buildSrt + buildVid + buildCov;
      const buildPendingTags =
        a.vault_pending_count > 0
          ? buildStageSum > 0
            ? [
                buildAud > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待配音 ${buildAud}`, `Voice ${buildAud}`))}</span>` : "",
                buildSrt > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待字幕 ${buildSrt}`, `Sub ${buildSrt}`))}</span>` : "",
                buildVid > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待渲染 ${buildVid}`, `Render ${buildVid}`))}</span>` : "",
                buildCov > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待封面 ${buildCov}`, `Cover ${buildCov}`))}</span>` : "",
              ]
                .filter(Boolean)
                .join("")
            : `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待制作 ${a.vault_pending_count}`, `Build ${a.vault_pending_count}`))}</span>`
          : "";

      const acctHeldCnt = Math.max(0, Number(a.held_live_pending_count ?? 0));
      const acctReleasableCnt = Math.max(0, a.live_pending_count - acctHeldCnt);
      const publishHoldTag =
        acctHeldCnt > 0
          ? `<span class="ac-lf-mini-pill is-hold tabular">${esc(
              tr(`暂扣 ${acctHeldCnt} · 可发 ${acctReleasableCnt}`, `Held ${acctHeldCnt} · Open ${acctReleasableCnt}`),
            )}</span>`
          : "";

      const actionTags = [
        editionTags,
        publishHoldTag,
        hasCooldownHold ? `<span class="ac-lf-mini-pill is-cooldown tabular">${esc(tr(`冻结 ${heldEntries.length} 类写入`, `${heldEntries.length} holds`))}</span>` : "",
        swapVid > 0 ? `<span class="ac-lf-mini-pill is-swap tabular">${esc(tr(`换视频 ${swapVid}`, `Video ${swapVid}`))}</span>` : "",
        swapCov > 0 ? `<span class="ac-lf-mini-pill is-cover tabular">${esc(tr(`换封面 ${swapCov}`, `Cover ${swapCov}`))}</span>` : "",
        swapCopy > 0 ? `<span class="ac-lf-mini-pill is-copy tabular">${esc(tr(`换文案 ${swapCopy}`, `Copy ${swapCopy}`))}</span>` : "",
        swapCar > 0 ? `<span class="ac-lf-mini-pill is-swap tabular">${esc(tr(`换图文 ${swapCar}`, `Carousel ${swapCar}`))}</span>` : "",
        pubNew > 0 ? `<span class="ac-lf-mini-pill is-prem tabular">${esc(tr(`待首发 ${pubNew}`, `Premiere ${pubNew}`))}</span>` : "",
        acctAssetReady > 0 ? `<span class="ac-lf-mini-pill is-done tabular">${esc(tr(`底片已封存 ${acctAssetReady}`, `Assets ${acctAssetReady}`))}</span>` : "",
        repub > 0 ? `<span class="ac-lf-mini-pill is-repub tabular">${esc(tr(`重发 ${repub}`, `Republish ${repub}`))}</span>` : "",
        buildPendingTags,
      ]
        .filter(Boolean)
        .join("");

      const tipLines = [
        tr(`内部编号（ID）：${a.account_id}`, `Internal ID: ${a.account_id}`),
        tr(
          `对齐进度：${a.aligned_count} / ${a.total_active}（${pct}%） · 待制作 ${a.vault_pending_count} · 平台待同步 ${a.live_pending_count}`,
          `Aligned: ${a.aligned_count} / ${a.total_active} (${pct}%) · Build ${a.vault_pending_count} · Live ${a.live_pending_count}`,
        ),
        acctHeldCnt > 0
          ? tr(
              `发布暂扣（Hold）：已暂扣 ${acctHeldCnt} 集 · 可发布待同步 ${acctReleasableCnt} 集`,
              `Publish Holds: ${acctHeldCnt} held · ${acctReleasableCnt} releasable`,
            )
          : "",
        hasCooldownHold
          ? tr(
              `冷静期冻结：${heldEntries.map(([hk]) => (hk === "write_hold" ? "全量写入" : hk)).join(", ")}（至 ${maxHoldUntil}）${cpol?.reason ? ` · ${cpol.reason}` : ""}`,
              `Cooldown hold: ${heldEntries.map(([hk]) => hk).join(", ")} (until ${maxHoldUntil})${cpol?.reason ? ` · ${cpol.reason}` : ""}`,
            )
          : "",
        acctEd && acctEd.totalAnimations > 0
          ? tr(
              `总版本水位：${headCode || "Std 2.7"} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations} 集（基线 Std ${acctEd.targetEdition} ${acctEd.vaultAtTargetCount}/${acctEd.totalAnimations}）`,
              `Edition Watermark: ${headCode || "Std 2.7"} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations} (Floor Std ${acctEd.targetEdition} ${acctEd.vaultAtTargetCount}/${acctEd.totalAnimations})`,
            )
          : "",
        rt?.currentItem ? tr(`当前处理：${rt.currentItem}`, `Current: ${rt.currentItem}`) : "",
        rt && (rt.sessionVerified ?? 0) > 0
          ? tr(`本轮已核验：${rt.sessionVerified} 集`, `Verified this session: ${rt.sessionVerified}`)
          : "",
      ];

      const platRowsHtml = (() => {
        const emptySlot = `<div class="ac-lf-v3-acct-plats is-empty" aria-hidden="true"></div>`;
        const bp = a.by_platform;
        if (!bp || typeof bp !== "object") return emptySlot;
        const keys = sortPlatformIds(Object.keys(bp)).filter((pk) => {
          const pv = bp[pk];
          return pv && (Number(pv.total_active || 0) > 0 || Number(pv.live_pending_count || 0) > 0);
        });
        if (keys.length === 0) return emptySlot;
        const wInfo = v3.warmup_status?.[a.account_id];
        const xhsHoldLabel = resolveXhsHoldLabel(wInfo);
        return `<div class="ac-lf-v3-acct-plats">${keys
          .map((pk) => {
            const pv = bp[pk]!;
            const pLp = Number(pv.live_pending_count || 0);
            const pPub = pv.publish_new_count ?? Number(pv.premiere_buckets?.total || 0);
            const pSwap = pv.swap_count ?? (pLp > 0 && pPub === 0 ? pLp : Math.max(0, pLp - pPub));
            const pAsset = Number(pv.asset_ready_count || 0);
            const pStatParts: string[] = [];
            if (pLp > 0) {
              if (pPub > 0) pStatParts.push(tr(`首发 ${pPub}`, `Prem ${pPub}`));
              if (pSwap > 0) pStatParts.push(tr(`换 ${pSwap}`, `Swap ${pSwap}`));
              if (pPub === 0 && pSwap === 0) pStatParts.push(tr(`待同步 ${pLp}`, `Live ${pLp}`));
            } else if (Number(pv.vault_pending_count || 0) > 0) {
              pStatParts.push(tr(`待产 ${pv.vault_pending_count}`, `Build ${pv.vault_pending_count}`));
            } else {
              pStatParts.push(tr(`已对齐 ${pv.aligned_count}`, `${pv.aligned_count} aligned`));
            }
            if (pAsset > 0) pStatParts.push(tr(`底片 ${pAsset}`, `Assets ${pAsset}`));
            const holdBadge =
              pk === "xiaohongshu" && xhsHoldLabel
                ? `<span class="ac-lf-plat-hold-tag">${esc(xhsHoldLabel)}</span>`
                : "";
            return `<div class="ac-lf-v3-acct-plat-row"><div class="ac-lf-v3-acct-plat-left">${renderPlatformBadgeHtml(pk, { compact: true, extraClass: "is-micro" })}${holdBadge}</div><span class="ac-lf-v3-acct-plat-nums">${esc(pStatParts.join(" · "))}</span></div>`;
          })
          .join("")}</div>`;
      })();

      return `
        <button type="button" class="ac-lf-v3-acct-card ${isSel ? "is-selected" : ""} ${!a.conservation_ok ? "is-error" : ""}" data-lf-acct="${esc(a.account_id)}" aria-pressed="${isSel ? "true" : "false"}">
          <div class="ac-lf-v3-acct-head">
            <div class="ac-lf-v3-acct-identity">
              <strong class="ac-lf-v3-acct-name">${esc(disp.label)}</strong>
              <span class="ac-lf-v3-acct-id mono" title="${esc(tr("账号内部 ID", "Internal account ID"))}">${esc(a.account_id)}</span>
              ${infoTipHtml(disp.label, tipLines)}
            </div>
            ${rtBadge}
          </div>
          <div class="ac-lf-v3-acct-metrics tabular">
            <span><strong>${a.aligned_count}</strong> / ${publishableDenom} ${esc(tr("已对齐", "aligned"))}</span>
            <span class="ac-lf-v3-acct-sub">${esc(tr(`待制作 ${a.vault_pending_count} · 待同步 ${a.live_pending_count}${acctAssetReady > 0 ? ` · 底片 ${acctAssetReady}` : ""}`, `Build ${a.vault_pending_count} · Live ${a.live_pending_count}${acctAssetReady > 0 ? ` · Assets ${acctAssetReady}` : ""}`))}</span>
          </div>
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
          </div>
          ${platRowsHtml}
          <div class="ac-lf-v3-acct-tags">
            ${actionTags || `<span class="ac-lf-mini-pill is-done">${esc(tr("全部对齐 ✓", "All aligned ✓"))}</span>`}
          </div>
        </button>
      `;
    })
    .join("");

  const totalAssetReady = Math.max(
    0,
    Number(
      v3.conservation_check?.asset_ready_count ??
        v3.queue_depth?.asset_ready_count ??
        v3.queue_depth?.asset_ready ??
        0,
    ),
  );
  const assetReadyChip =
    totalAssetReady > 0
      ? `<span class="ac-arch-chip is-healthy tabular">${esc(
          tr(`内部拼接底片 ${totalAssetReady} 已封存`, `${totalAssetReady} assembly assets ready`),
        )}</span>`
      : "";
  const cstTodayStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const warmupChips = Object.entries(v3.warmup_status || {})
    .map(([aid, w]) => {
      const disp = resolveAccountDisplay(ac, v3, aid);
      const uState = w.unlock_state;
      const coolThru = String(w.cooldown_publish_until || "").slice(5, 10);
      const effDate = String(w.effective_unlock_date || w.target_unlock_date || "").slice(5, 10);
      const rawTarget = String(w.target_unlock_date || "").slice(0, 10);
      let badge = String(w.target_unlock_date || "D3");
      let cls = w.ready_for_d3_unlock ? "is-healthy" : "is-warn";
      if (uState === "cooldown_frozen") {
        badge = coolThru ? tr(`冷静期至 ${coolThru}`, `cooldown thru ${coolThru}`) : tr("冷静期冻结", "cooldown");
        cls = "is-warn";
      } else if (uState === "unlocked" || (!uState && rawTarget && rawTarget <= cstTodayStr)) {
        badge =
          typeof w.daily_cap === "number" && w.daily_cap > 0
            ? tr(`已解锁 · ${w.daily_cap}/日`, `open · ${w.daily_cap}/d`)
            : tr("已解锁", "open");
      } else if (uState === "warmup_locked" || effDate) {
        badge = effDate ? tr(`${effDate} 解锁`, `opens ${effDate}`) : tr("养号静默", "warm-up");
        cls = "is-warn";
      }
      return `<span class="ac-arch-chip ${cls} tabular">
        ${esc(
          tr(
            `${disp.label} 首发储备 ${w.vault_sealed_ready}/${w.total_reserve}（${badge}）`,
            `${disp.label} Launch Reserve ${w.vault_sealed_ready}/${w.total_reserve} (${badge})`,
          ),
        )}
      </span>`;
    })
    .join("") + assetReadyChip;

  const vaultChip =
    v3.vault && typeof v3.vault.free_tib === "number"
      ? `<span class="ac-arch-chip ${v3.vault.vault_mounted === false ? "is-error" : "is-healthy"} tabular">
          ${esc(
            tr(
              `片库余 ${v3.vault.free_tib.toFixed(1)} / ${(v3.vault.total_tib ?? v3.vault.free_tib).toFixed(1)} TiB`,
              `Vault ${v3.vault.free_tib.toFixed(1)} / ${(v3.vault.total_tib ?? v3.vault.free_tib).toFixed(1)} TiB free`,
            ),
          )}
        </span>`
      : "";

  const stageById = new Map<string, AutoCastLiveFloorStage>();
  for (const st of lf.stages || []) {
    stageById.set(st.id, st);
  }
  const mapBottleneckStageId = (raw: string): string => {
    const clean = raw.trim().toLowerCase();
    if (clean === "build_audio") return "audio";
    if (clean === "build_srt") return "srt";
    if (clean === "build_video") return "video";
    if (clean === "build_cover") return "cover";
    if (clean === "publish_new" || clean === "swap_video" || clean === "swap_cover" || clean === "swap_copy" || clean === "swap_carousel" || clean === "republish_deleted") return "publish";
    return clean;
  };
  const diagChips = (v3.bottlenecks || [])
    .filter((b) => {
      const codeLower = String(b.code || "").toLowerCase();
      const isPerf = b.kind === "performance" || codeLower.startsWith("slow_") || b.level === "info";
      if (!isPerf) return true;
      const mappedStage = b.stage ? stageById.get(mapBottleneckStageId(String(b.stage))) : undefined;
      if (!mappedStage) return true;
      return mappedStage.activeCount > 0 || (mappedStage.queuedCount ?? 0) > 0;
    })
    .slice(0, 6)
    .map((b) => {
      const codeLower = String(b.code || "").toLowerCase();
      const isPerf = b.kind === "performance" || codeLower.startsWith("slow_") || b.level === "info";
      const isCapacity = !isPerf && (b.kind === "capacity" || codeLower.startsWith("no_online_") || codeLower.startsWith("capacity_"));
      const isError = !isPerf && !isCapacity;
      const chipCls = isPerf ? "is-perf" : isError ? "is-error" : "is-warn";
      const prefix = isPerf
        ? tr("性能提示", "Perf Hint")
        : isError
          ? tr("异常报错", "Error")
          : tr("需关注", "Attention");
      const titleText = humanizeInternalTerms(enSafe(b.title, b.title_en, b.code));
      const detailText = humanizeInternalTerms(enSafe(b.detail, b.detail_en, ""));
      return (
        `<span class="ac-arch-chip ${chipCls} tabular" data-tip-title="${esc(prefix)}" data-tip-body="${esc(detailText || titleText)}">` +
        `${esc(prefix)}：${esc(titleText)}</span>`
      );
    })
    .join("");

  const totalHeldLivePending = Math.max(
    0,
    Number(
      v3.held_live_pending_count ??
        v3.view_model?.held_live_pending_count ??
        cc.held_live_pending_count ??
        0,
    ),
  );
  const totalReleasableLivePending = Math.max(0, cc.live_pending_count - totalHeldLivePending);
  const holdsSummaryChip =
    totalHeldLivePending > 0
      ? `<span class="ac-arch-chip is-warn tabular">
          ${esc(
            tr(
              `待同步分流：可发布 ${totalReleasableLivePending} · 已暂扣 (Hold) ${totalHeldLivePending}`,
              `Live Pending: Releasable ${totalReleasableLivePending} · Held ${totalHeldLivePending}`,
            ),
          )}
        </span>`
      : "";

  return `
    <section class="ac-lf-v3-conservation-card" aria-label="${esc(tr("状态守恒总控与分账号实时账本", "State Conservation & Account Ledgers"))}">
      <div class="ac-lf-v3-summary-row">
        <div class="ac-lf-strip-left">
          <span class="ac-arch-chip ${v3.invariants_ok ? "is-healthy" : "is-error"} tabular">
            ${esc(
              v3.invariants_ok
                ? (() => {
                    const compBl = Math.max(0, Number(cc.blocked_compliance_count || 0));
                    const extraParts = [
                      totalAssetReady > 0 ? tr(` + ${totalAssetReady} 底片`, ` + ${totalAssetReady} assets`) : "",
                      compBl > 0 ? tr(` + ${compBl} 合规`, ` + ${compBl} compliance`) : "",
                    ].join("");
                    return tr(
                      `守恒恒等 · ${cc.aligned_count} 对齐 + ${cc.vault_pending_count} 待制作 + ${cc.live_pending_count} 待同步 + ${cc.quarantined_count} 隔离${extraParts} = ${cc.total_active}`,
                      `Conserved · ${cc.aligned_count} aligned + ${cc.vault_pending_count} build + ${cc.live_pending_count} live + ${cc.quarantined_count} quarantined${extraParts} = ${cc.total_active}`,
                    );
                  })()
                : tr("守恒不变量异常！", "Invariant Drift!"),
            )}
          </span>
          ${holdsSummaryChip}
          <span class="ac-arch-chip is-healthy tabular">
            ${esc(
              tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
                ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
                  ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                    ? tr(
                        `成片 ${tp.sealed_ep_per_hour} 集/时 · 工序 ${tp.stages_per_hour} 次/时（活跃 ${tp.active_burst_min ?? tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                        `Sealed ${tp.sealed_ep_per_hour} ep/h · Stages ${tp.stages_per_hour}/h (active ${tp.active_burst_min ?? tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                      )
                    : tr(
                        `成片封装中 · 工序 ${tp.stages_per_hour} 次/时（活跃 ${tp.active_burst_min ?? tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                        `Sealing · Stages ${tp.stages_per_hour}/h (active ${tp.active_burst_min ?? tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                      )
                  : tr(
                      `成片 0 集/时 · 工序 0 次/时（近 ${tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                      `Sealed 0 ep/h · Stages 0/h (${tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                    )
                : tr(
                    `吞吐 ${tp.ep_per_hour} 集/小时（近 ${tp.window_min}m 完成 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                    `Throughput ${tp.ep_per_hour} ep/h (${tp.window_min}m commits ${tp.committed_stages} · acks ${tp.published_acks})`,
                  ),
            )}
          </span>
          <span class="ac-arch-chip ${qCount === 0 ? "is-healthy" : "is-error"} tabular">
            ${esc(qCount === 0 ? tr("隔离区 0 集", "Quarantine 0") : tr(`隔离区 ${qCount} 集`, `Quarantined ${qCount}`))}
          </span>
          ${buildQuarantineRepairChipHtml(v3)}
          ${vaultChip}
          ${warmupChips}
        </div>
      </div>
      ${acctCardsHtml ? `<div class="ac-lf-v3-acct-grid">${acctCardsHtml}</div>` : ""}
      ${diagChips ? `<div class="ac-lf-v3-diag-row">${diagChips}</div>` : ""}
    </section>
  `;
}


export function resolveSubEngineUiMeta(engineId: string, entry?: AutoCastV3SubEngineSummary): {
  label: string;
  costShort: string;
} {
  let label = engineId;
  let costFallback = "metadata_or_qa_only";
  switch (engineId) {
    case "asset_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("剪纸视觉资产引擎", "Papercut & Skeletal Asset Engine"));
      costFallback = "stage_and_film_only";
      break;
    case "stage_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("舞台动画与运镜引擎", "2.5D Stage & Camera Engine"));
      costFallback = "stage_and_film_only";
      break;
    case "voice_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("配音与韵律母带引擎", "VoxCPM2 Voice & Prosody Engine"));
      costFallback = "revoice_and_render";
      break;
    case "subtitle_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("字幕对齐与多语排版引擎", "Verbatim & Micro-Badge Subtitle Engine"));
      costFallback = "subtitle_and_film_only";
      break;
    case "qa_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("质控与平台合规引擎", "50-Pt Motion QA & Compliance Engine"));
      costFallback = "metadata_or_qa_only";
      break;
    case "package_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("封面与交付封装引擎", "4:3 Locked Poster & Packaging Engine"));
      costFallback = "cover_only";
      break;
    default:
      label = enSafe(entry?.labelZh || engineId, entry?.labelEn || engineId, engineId);
      break;
  }
  const costKey = entry?.upgradeCostAction || costFallback;
  const costMeta = resolveSurgicalActionUiMeta(costKey);
  return { label, costShort: costMeta.label };
}

export function resolveSurgicalActionUiMeta(
  actionId: string,
  et?: AutoCastV3EditionTelemetry,
): { label: string; tier: string; chipKind: "clean" | "swap" | "work" } {
  const cat = et?.surgicalActionsCatalog?.[actionId];
  switch (actionId) {
    case "no_op":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("已达标免操作", "Up-to-Date (No-Op)")),
        tier: tr("免算力", "0 Compute"),
        chipKind: "clean",
      };
    case "publish_swap_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅线上后台换片/换封面", "In-Place Live Swap Only")),
        tier: tr("零重算", "0 Render"),
        chipKind: "swap",
      };
    case "metadata_or_qa_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅质控重审/溯源补签", "QA Re-Audit / Provenance")),
        tier: tr("纯 CPU", "CPU Meta"),
        chipKind: "work",
      };
    case "cover_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅 4:3 海报封面重出", "4:3 Poster Cover Only")),
        tier: tr("极速封面", "Fast Cover"),
        chipKind: "work",
      };
    case "subtitle_and_film_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("零配音字幕对齐/微铭牌重拍", "Zero-TTS Subtitle & Filming")),
        tier: tr("零配音", "Zero-TTS"),
        chipKind: "work",
      };
    case "stage_and_film_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("零配音剪纸/舞台升级重拍", "Zero-TTS Stage & Filming")),
        tier: tr("零配音", "Zero-TTS"),
        chipKind: "work",
      };
    case "revoice_and_render":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("重配音+全画面重制", "Re-Voice & Full Render")),
        tier: tr("GPU 配音", "GPU TTS"),
        chipKind: "work",
      };
    default:
      return {
        label: enSafe(cat?.labelZh || actionId, cat?.labelEn || actionId, actionId),
        tier: tr("增量", "Delta"),
        chipKind: "work",
      };
  }
}

export function resolveStagePluginLabel(pluginId: string, summary?: { labelZh?: string; labelEn?: string }): string {
  switch (pluginId) {
    case "papercut_theatre":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("立体剪纸", "Papercut"));
    case "motion_editorial":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("信息杂志", "Editorial"));
    case "manim_mechanism":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("Manim 动力学", "Manim"));
    case "three_npr_3d":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("3D 剖面", "3D NPR"));
    case "stage_chrome":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("舞台外框", "Chrome"));
    case "paper_theatre":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("早期纸剧场", "Paper Legacy"));
    default:
      return enSafe(summary?.labelZh || pluginId, summary?.labelEn || pluginId, pluginId);
  }
}

export function buildV3SubEngineEditionPanelHtml(
  ac: AutoCastView,
  lf: AutoCastStoredLiveFloorSnapshot,
  state: AutoCastPageState,
): string {
  const v3 = lf.v3Snapshot;
  const et = v3?.edition_telemetry;
  if (!et || !(et.totalAnimations > 0)) return "";

  const activeAcct =
    state.liveAccountFilter && et.accounts && et.accounts[state.liveAccountFilter]
      ? state.liveAccountFilter
      : null;
  const scopedAcct: AutoCastV3AccountEditionTelemetry | null = activeAcct ? et.accounts[activeAcct] || null : null;

  const tot = scopedAcct ? scopedAcct.totalAnimations : et.totalAnimations;
  const atTarget = scopedAcct ? scopedAcct.vaultAtTargetCount : et.vaultAtTargetCount;
  const atHead = scopedAcct ? scopedAcct.vaultAtHeadCount : et.vaultAtHeadCount;
  const headPct =
    tot > 0
      ? typeof (scopedAcct ? scopedAcct.vaultAtHeadPct : et.vaultAtHeadPct) === "number"
        ? Number((scopedAcct ? scopedAcct.vaultAtHeadPct : et.vaultAtHeadPct)!.toFixed(1))
        : Number(((atHead / tot) * 100).toFixed(1))
      : 100;
  const activeHeadEd = String((scopedAcct ? scopedAcct.headTargetEdition : et.headTargetEdition) || "2.7").trim();
  const headCode =
    (scopedAcct ? scopedAcct.headTargetEditionCode : et.headTargetEditionCode) ||
    `Std ${activeHeadEd}`;
  const targetCode =
    (scopedAcct ? scopedAcct.targetEditionCode : et.targetEditionCode) ||
    `Std ${(scopedAcct ? scopedAcct.targetEdition : et.targetEdition) || "2.4"}`;

  const byEditionMap = (scopedAcct ? scopedAcct.vaultByEdition : et.vaultByEdition) || {};
  const planCounts = (scopedAcct ? scopedAcct.subEngineUpgradePlanCounts : et.subEngineUpgradePlanCounts) || {};
  const subEnginesMap = (scopedAcct ? scopedAcct.subEngines : et.subEngines) || {};
  const subOrder =
    Array.isArray(et.subEnginesOrder) && et.subEnginesOrder.length > 0
      ? et.subEnginesOrder
      : [...CANONICAL_SUB_ENGINES_ORDER];
  const actionsOrder =
    Array.isArray(et.surgicalActionsOrder) && et.surgicalActionsOrder.length > 0
      ? et.surgicalActionsOrder
      : [...CANONICAL_SURGICAL_ACTIONS_ORDER];

  const revoiceDebt = Number(planCounts.revoice_and_render || 0);
  const scopeLabel = activeAcct
    ? resolveAccountDisplay(ac, v3, activeAcct).label
    : tr("全矩阵三账号", "All Matrix Accounts");

  const acctButtonsHtml = [
    `<button type="button" class="ac-lf-ed-scope-btn ${!activeAcct ? "is-active" : ""} tabular" data-lf-acct="" aria-pressed="${!activeAcct ? "true" : "false"}">${esc(tr(`全矩阵 (${et.totalAnimations})`, `All (${et.totalAnimations})`))}</button>`,
    ...Object.entries(et.accounts || {}).map(([aid, aEd]) => {
      const disp = resolveAccountDisplay(ac, v3, aid);
      const sel = activeAcct === aid;
      return `<button type="button" class="ac-lf-ed-scope-btn ${sel ? "is-active" : ""} tabular" data-lf-acct="${esc(aid)}" aria-pressed="${sel ? "true" : "false"}">${esc(`${disp.label} (${aEd.vaultAtHeadCount}/${aEd.totalAnimations})`)}</button>`;
    }),
  ].join("");

  const editionDistPills = Object.entries(byEditionMap)
    .filter(([, cnt]) => Number(cnt) > 0)
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .map(([edKey, cnt]) => {
      const label = edKey.startsWith("0.0") ? tr("待封存", "Unsealed") : `Std ${edKey}`;
      const isHeadPill = !edKey.startsWith("0.0") && compareEditionSemverTuple(edKey, activeHeadEd) >= 0;
      return `<span class="ac-lf-mini-pill ${isHeadPill ? "is-edition-head" : "is-edition"} tabular">${esc(`${label}: ${cnt}`)}</span>`;
    })
    .join("");

  const subEngineCardsHtml = subOrder
    .map((engId) => {
      const entry = subEnginesMap[engId];
      const ui = resolveSubEngineUiMeta(engId, entry);
      const totalC = entry ? entry.totalCount : tot;
      const readyC = entry ? entry.readyCount : tot;
      const lagC = entry ? entry.laggingCount : 0;
      const rPct = totalC > 0 ? Math.min(100, Number(((readyC / totalC) * 100).toFixed(1))) : 100;
      const latestBadge = entry?.latestSemverLabel || (entry?.latestSemver ? `v${entry.latestSemver}` : "v2.5.0");
      const semverEntries = Object.entries(entry?.bySemver || {})
        .filter(([, c]) => Number(c) > 0)
        .slice(0, 4);
      const semverPillsHtml = semverEntries
        .map(([sv, c]) => `<span class="ac-lf-semver-pill mono tabular">${esc(`v${sv} · ${c}`)}</span>`)
        .join("");

      let headerBadgeText = latestBadge;
      let headerBadgeTitle = tr("最新引擎目标版本", "Latest Target SemVer");
      let pillsContentHtml = semverPillsHtml || `<span class="ac-lf-semver-pill mono tabular">${esc(latestBadge)}</span>`;

      if (engId === "stage_engine" && entry?.stagePlugins && Object.keys(entry.stagePlugins).length > 0) {
        const spMap = entry.stagePlugins;
        const orderedIds: string[] = [];
        const seenIds = new Set<string>();
        for (const pid of entry.stagePluginsOrder || []) {
          if (pid in spMap && !seenIds.has(pid)) {
            orderedIds.push(pid);
            seenIds.add(pid);
          }
        }
        for (const pid of Object.keys(spMap).sort()) {
          if (!seenIds.has(pid)) {
            orderedIds.push(pid);
            seenIds.add(pid);
          }
        }
        const activePlugins = orderedIds.map((pid) => spMap[pid]!).filter((p) => Number(p.episodeCount || 0) > 0);
        const standbyPlugins = orderedIds.map((pid) => spMap[pid]!).filter((p) => Number(p.episodeCount || 0) === 0);
        if (activePlugins.length > 0) {
          if (activePlugins.length > 1) {
            headerBadgeText = tr(`${activePlugins.length} 插件`, `${activePlugins.length} plugins`);
            headerBadgeTitle = activePlugins
              .map((p) => `${resolveStagePluginLabel(p.pluginId, p)} v${p.latestSemver}`)
              .join(" · ");
          }
          const activePills = activePlugins
            .map((p) => {
              const pLabel = resolveStagePluginLabel(p.pluginId, p);
              const domVer = p.dominantSemver || p.latestSemver;
              const isLag = Number(p.laggingCount || 0) > 0;
              const floorTxt = p.requiredFloorSemver ? ` (floor v${p.requiredFloorSemver})` : "";
              const tip = `${pLabel} [${p.pluginId}] · v${domVer}${floorTxt} · ${tr(`${p.readyCount}/${p.episodeCount} 达标`, `${p.readyCount}/${p.episodeCount} ready`)}`;
              const lagEm = isLag ? ` <em>${esc(tr(`待升 ${p.laggingCount}`, `${p.laggingCount} lag`))}</em>` : "";
              return `<span class="ac-lf-semver-pill ac-lf-plugin-pill ${isLag ? "is-lag" : "is-ready"} mono tabular" data-stage-plugin="${esc(p.pluginId)}" title="${esc(tip)}">${esc(`${pLabel} v${domVer} · ${p.episodeCount}`)}${lagEm}</span>`;
            })
            .join("");
          const standbyPill =
            standbyPlugins.length > 0
              ? `<span class="ac-lf-semver-pill ac-lf-plugin-pill is-standby tabular" data-stage-plugins-standby="${standbyPlugins.length}" title="${esc(standbyPlugins.map((p) => `${resolveStagePluginLabel(p.pluginId, p)} v${p.latestSemver}`).join(" · "))}">${esc(tr(`+${standbyPlugins.length} 插件就绪`, `+${standbyPlugins.length} ready`))}</span>`
              : "";
          pillsContentHtml = `${activePills}${standbyPill}`;
        }
      }

      return `
        <article class="ac-lf-subengine-card ${lagC === 0 ? "is-ready" : "is-lagging"}" data-sub-engine="${esc(engId)}">
          <div class="ac-lf-se-top">
            <div class="ac-lf-se-name-wrap">
              <strong class="ac-lf-se-name">${esc(ui.label)}</strong>
              <span class="ac-lf-se-id mono">${esc(engId)}</span>
            </div>
            <span class="ac-lf-se-latest mono tabular" title="${esc(headerBadgeTitle)}">${esc(headerBadgeText)}</span>
          </div>
          <div class="ac-lf-se-waterline">
            <div class="ac-lf-se-counts tabular">
              <span><strong>${readyC}</strong> / ${totalC} ${esc(tr(`达标 (${rPct}%)`, `ready (${rPct}%)`))}</span>
              <span class="ac-lf-se-lag-tag ${lagC === 0 ? "is-ok" : "is-warn"}">${esc(lagC === 0 ? tr("满贯 ✓", "100% Ready") : tr(`待升级 ${lagC}`, `${lagC} Lagging`))}</span>
            </div>
            <div class="ac-progress-track">
              <div class="ac-progress-seg ${lagC === 0 ? "ac-seg-verified" : "ac-seg-staged"}" style="width:${Math.round(rPct)}%"></div>
            </div>
          </div>
          <div class="ac-lf-semver-pills">
            ${pillsContentHtml}
          </div>
          <div class="ac-lf-se-foot">
            <span>${esc(tr("升级路由", "Upgrade Route"))}</span>
            <span class="tabular">${esc(ui.costShort)}</span>
          </div>
        </article>
      `;
    })
    .join("");

  const hasPlanData = Object.keys(planCounts).length > 0;
  const routingChipsHtml = hasPlanData
    ? actionsOrder
        .map((actId) => {
          const cnt = Number(planCounts[actId] || 0);
          const sharePct = tot > 0 && cnt > 0 ? `${((cnt / tot) * 100).toFixed(1)}%` : "0%";
          const meta = resolveSurgicalActionUiMeta(actId, et);
          const stateCls = cnt === 0 ? "is-zero" : `is-active-${meta.chipKind}`;
          return `
            <div class="ac-lf-routing-chip ${stateCls}" data-upgrade-action="${esc(actId)}">
              <div class="ac-lf-routing-chip-top">
                <span class="ac-lf-routing-label">${esc(meta.label)}</span>
                <span class="ac-lf-routing-tier">${esc(meta.tier)}</span>
              </div>
              <div class="ac-lf-routing-val tabular">
                ${esc(tr(`${cnt} 集`, `${cnt} ep`))}<span class="ac-lf-routing-pct">(${esc(sharePct)})</span>
              </div>
            </div>
          `;
        })
        .join("")
    : "";

  const hasSubEngines = Object.keys(subEnginesMap).length > 0;
  if (!hasSubEngines && !hasPlanData) return "";

  return `
    <section class="ac-lf-edition-panel" aria-label="${esc(tr("六大子引擎 SemVer 水位与最小代价升级路由", "6-Sub-Engine SemVer Watermarks & Surgical Upgrade Routing"))}">
      <div class="ac-lf-edition-head">
        <div class="ac-lf-edition-title-group">
          <h3 class="ac-lf-edition-title">${esc(tr("六大子引擎 SemVer 水位与最小代价升级路由", "6-Sub-Engine SemVer Watermarks & Surgical Upgrade Routing"))}</h3>
          ${infoTipHtml(
            tr("OPL 模块化子引擎版本水位", "Modular 6-Sub-Engine Edition Watermarks"),
            [
              tr(
                "将每部动画拆分为资产、舞台、配音、字幕、质控、封装六大独立 SemVer 子引擎，精准定位待升级模块，杜绝整片盲目重配音。",
                "Splits each animation into 6 independent SemVer sub-engines (Asset, Stage, Voice, Subtitle, QA, Packaging) to route upgrades at minimal compute cost without redundant TTS re-voicing.",
              ),
              tr(
                "舞台引擎支持多风格插件并行共存并按各集实际依赖独立判定版本水位，未使用的插件升级不会误伤存量剧集。",
                "Stage engine hosts parallel style plugins with independent SemVer; lagging checks apply strictly to plugins each episode depends on, avoiding false legacy alerts.",
              ),
              tr(
                `当前视角：${scopeLabel} · 头排标准 ${headCode} 已达标 ${atHead}/${tot} 集（${headPct}%）`,
                `Current Scope: ${scopeLabel} · Head ${headCode} ready ${atHead}/${tot} (${headPct}%)`,
              ),
            ],
          )}
        </div>
        <span class="ac-lf-deck-subnote">${esc(
          tr(
            "按独立代码子引擎 SemVer 水位精准路由最小代价工序，杜绝整片盲目重配音",
            "Per-engine SemVer watermarks route minimal-cost upgrades without blind TTS re-voicing",
          ),
        )}</span>
        <div class="ac-lf-edition-kpis">
          <span class="ac-arch-chip ${atHead === tot ? "is-healthy" : "is-info"} tabular">${esc(tr(`${headCode} 达标 ${atHead}/${tot} (${headPct}%)`, `${headCode} Ready ${atHead}/${tot} (${headPct}%)`))}</span>
          <span class="ac-arch-chip ${atTarget === tot ? "is-healthy" : "is-warn"} tabular">${esc(tr(`基线 ${targetCode}+ ${atTarget}/${tot}`, `Floor ${targetCode}+ ${atTarget}/${tot}`))}</span>
          <span class="ac-arch-chip ${revoiceDebt === 0 ? "is-healthy" : "is-warn"} tabular">${esc(revoiceDebt === 0 ? tr("重配音欠账 0 集 · 100% 零配音路由", "0 Re-Voice Debt · 100% Zero-TTS") : tr(`待重配音 ${revoiceDebt} 集`, `${revoiceDebt} Re-Voice Needed`))}</span>
        </div>
      </div>
      <div class="ac-lf-edition-scope-bar">
        <div class="ac-lf-edition-acct-pills">${acctButtonsHtml}</div>
        <div class="ac-lf-edition-dist-pills">${editionDistPills}</div>
      </div>
      ${buildClusterComputeFenceSummaryHtml(lf)}
      ${hasSubEngines ? `<div class="ac-lf-subengine-grid">${subEngineCardsHtml}</div>` : ""}
      ${
        routingChipsHtml
          ? `<div class="ac-lf-routing-block">
              <div class="ac-lf-routing-head">
                <span class="ac-lf-routing-title">${esc(tr("最小代价手术式升级路由（7 档算力分层）", "Minimal-Cost Surgical Upgrade Routing (7 Compute Tiers)"))}</span>
                <span class="ac-lf-routing-hint">${esc(tr(`当前范围：${scopeLabel} · 共 ${tot} 集`, `Scope: ${scopeLabel} · ${tot} episodes`))}</span>
              </div>
              <div class="ac-lf-routing-strip">${routingChipsHtml}</div>
            </div>`
          : ""
      }
    </section>
  `;
}


