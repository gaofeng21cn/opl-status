import {
  sendOwnerOnlyHomeInfraAlert,
  sendOwnerOnlyOplLinkAlert,
  type ApnsHttpTransport,
} from "../../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../../catalog.ts";
import { invalidateStatusCache } from "../../storage.ts";
import {
  authenticateTenantIngestRequest,
  deleteTenantVaultEntry,
  ensureTenantSpace,
  getTenantVaultEntry,
  listAllTenantSpaces,
  listTenantIngestTokens,
  maybeMigrateLegacyKeysForTenant,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
  updateTenantVaultEntryWithCas,
} from "../../tenant/vault.ts";
import type {
  AutoCastAccountSummary,
  AutoCastDeadmanEvent,
  AutoCastDeadmanFenceNotifiedEntry,
  AutoCastDeadmanState,
  AutoCastEpisodeStage,
  AutoCastHistoryDay,
  AutoCastLedgerEntry,
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastLiveFloorPayload,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorWorkerPool,
  AutoCastTopEpisodeTrafficItem,
  AutoCastV3DashboardSnapshot,
  AutoCastV3Lanes,
  AutoCastMatrixAccountConfig,
  AutoCastMatrixView,
  AutoCastMediaKind,
  AutoCastNavSummary,
  AutoCastProductionPayload,
  AutoCastPublishPayload,
  AutoCastPublishStationInfo,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastStoredProductionSnapshot,
  AutoCastStoredPublishSnapshot,
  AutoCastStyleId,
  AutoCastTopicDomainSummary,
  AutoCastUpgradeCandidate,
  AutoCastWorkshopInfo,
  AutoCastView,
  Env,
  HealthState,
  TenantSpaceRecord,
  UserSession,
} from "../../types.ts";
import { jsonResponse, jsonResponseWithEtag, requireTenantSession } from "../http.ts";
import { computeMinutesSince, normalizeSha, reconcileAutoCastSnapshots } from "../autocast-legacy-v2.ts";
import {
  AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
  buildV3TopicDomains,
  formatFenceLagToken,
  mapV3ActionToStageMeta,
  mergeCanonicalV3Nodes,
  normalizeV3EpisodeStage,
} from "../autocast-formatters.ts";
import {
  actionToStageId,
  buildLiveFloorAlerts,
  buildLiveFloorNodesAndLeases,
  buildLiveFloorRecentFinished,
  buildLiveFloorSchedules,
  buildLiveFloorWorkerPools,
  buildLiveFloorWorkloadsAndStages,
  buildV3BottleneckList,
} from "../autocast-livefloor-ui.ts";

const VAULT_PROD_KEY = "autocast:prod";
import {
  AUTOCAST_HISTORY_TTL_SEC, DEFAULT_AUTOCAST_STALE_MINUTES, VAULT_DEADMAN_KEY,
} from "./constants.ts";
import { readTenantAutoCastBundle } from "./storage.ts";
import { projectV3AutoCastView, resolveV3Health, deriveV3RunnerState, type DueLaggingFenceNodeInfo, type OnlineLaggingFenceNodeInfo } from "./v3-projection.ts";

export function defaultAutoCastDeadman(): AutoCastDeadmanState {
  return {
    status: "idle",
    reason: null,
    alertSince: null,
    lastAlertAt: null,
    lastRecoveryAt: null,
    recentEvents: [],
  };
}

export function appendDeadmanEvent(
  events: AutoCastDeadmanEvent[],
  ev: AutoCastDeadmanEvent,
): AutoCastDeadmanEvent[] {
  return [ev, ...events].slice(0, 20);
}


export function extractOnlineLaggingFenceNodes(
  nodes: AutoCastLiveFloorNode[] | undefined,
): OnlineLaggingFenceNodeInfo[] {
  if (!Array.isArray(nodes)) return [];
  const out: OnlineLaggingFenceNodeInfo[] = [];
  for (const n of nodes) {
    if (!n || !n.online || n.nodeId === "PUB-03" || n.versionFenceState !== "lagging") continue;
    const laggingSubEngines = Array.isArray(n.laggingSubEngines) ? [...n.laggingSubEngines] : [];
    out.push({
      nodeId: n.nodeId,
      laggingSubEngines,
      signature: [...laggingSubEngines].sort().join(",") || "lagging",
    });
  }
  return out;
}

export function areStringRecordsEqual(
  a: Record<string, string> | undefined,
  b: Record<string, string>,
): boolean {
  const aObj = a ?? {};
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return bKeys.every((k) => aObj[k] === b[k]);
}

export function areNotifiedRecordsEqual(
  a: Record<string, AutoCastDeadmanFenceNotifiedEntry> | undefined,
  b: Record<string, AutoCastDeadmanFenceNotifiedEntry>,
): boolean {
  const aObj = a ?? {};
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return bKeys.every(
    (k) => aObj[k]?.alertedAt === b[k]?.alertedAt && aObj[k]?.signature === b[k]?.signature,
  );
}

export function reconcileDeadmanFenceLagState(
  prevSince: Record<string, string> | undefined,
  prevNotified: Record<string, AutoCastDeadmanFenceNotifiedEntry> | undefined,
  onlineLagging: OnlineLaggingFenceNodeInfo[],
  defaultSinceIso: string,
): {
  fenceLaggingSince: Record<string, string>;
  fenceNotifiedNodes: Record<string, AutoCastDeadmanFenceNotifiedEntry>;
  changed: boolean;
} {
  const nextSince: Record<string, string> = {};
  const nextNotified: Record<string, AutoCastDeadmanFenceNotifiedEntry> = {};
  for (const item of onlineLagging) {
    const existingSince = prevSince?.[item.nodeId];
    nextSince[item.nodeId] =
      existingSince && Number.isFinite(Date.parse(existingSince)) ? existingSince : defaultSinceIso;
    const existingNotif = prevNotified?.[item.nodeId];
    if (existingNotif) {
      nextNotified[item.nodeId] = existingNotif;
    }
  }
  const changed =
    !areStringRecordsEqual(prevSince, nextSince) ||
    !areNotifiedRecordsEqual(prevNotified, nextNotified);
  return {
    fenceLaggingSince: nextSince,
    fenceNotifiedNodes: nextNotified,
    changed,
  };
}

export function withDeadmanFenceFields(
  base: Omit<AutoCastDeadmanState, "fenceLaggingSince" | "fenceNotifiedNodes">,
  fenceLaggingSince: Record<string, string>,
  fenceNotifiedNodes: Record<string, AutoCastDeadmanFenceNotifiedEntry>,
): AutoCastDeadmanState {
  return {
    ...base,
    ...(Object.keys(fenceLaggingSince).length > 0 ? { fenceLaggingSince } : {}),
    ...(Object.keys(fenceNotifiedNodes).length > 0 ? { fenceNotifiedNodes } : {}),
  };
}

export function buildFenceLagDeadmanPushPayload(dueNodes: DueLaggingFenceNodeInfo[]): {
  title: string;
  summary: string;
  details: string[];
  earliestSinceIso: string;
} {
  const sortedByAge = [...dueNodes].sort((a, b) => b.elapsedMs - a.elapsedMs);
  const earliestSinceIso = sortedByAge[0]?.sinceIso ?? new Date().toISOString();
  const maxMinutes = Math.max(
    AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
    Math.floor((sortedByAge[0]?.elapsedMs ?? 0) / 60_000),
  );
  const nodeIdsZh = dueNodes.map((d) => d.nodeId).join("、");
  const title =
    dueNodes.length === 1
      ? `算力节点 ${nodeIdsZh} 版本栅栏持续落后 (${maxMinutes}m)`
      : `${dueNodes.length} 台算力节点（${nodeIdsZh}）版本栅栏持续落后 (${maxMinutes}m)`;
  const summary =
    dueNodes.length === 1
      ? `在线算力节点 ${nodeIdsZh} 子引擎版本落后已持续 ${maxMinutes} 分钟（超过 ${AUTOCAST_FENCE_LAG_DEADMAN_MINUTES} 分钟阈值），已被版本栅栏持续拦截，请同步工作台清单触发热重载。`
      : `${dueNodes.length} 台在线算力节点（${nodeIdsZh}）子引擎版本落后已持续超过 ${AUTOCAST_FENCE_LAG_DEADMAN_MINUTES} 分钟，已被版本栅栏持续拦截，请同步工作台清单触发热重载。`;
  const details = dueNodes.map((d) => {
    const durMin = Math.max(AUTOCAST_FENCE_LAG_DEADMAN_MINUTES, Math.floor(d.elapsedMs / 60_000));
    const items = d.laggingSubEngines.map((t) => formatFenceLagToken(t, "zh")).join("、");
    return items
      ? `${d.nodeId}（持续 ${durMin}m，自 ${d.sinceIso}）：${items}`
      : `${d.nodeId}（持续 ${durMin}m，自 ${d.sinceIso}）`;
  });
  return { title, summary, details, earliestSinceIso };
}


async function evaluateSingleTenantAutoCastDeadman(
  env: Env,
  space: TenantSpaceRecord,
  nowMs: number,
  nowIso: string,
  opts?: { apnsTransport?: ApnsHttpTransport },
): Promise<void> {
  const bundle = await readTenantAutoCastBundle(env, space.tenantSub, nowIso);
  const staleThreshold = space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;

  // V3 single-source deadman: checks telemetry disconnection, authoritative V3 outages,
  // and sustained (>15m) online compute node versionFenceState === "lagging" (OPL Link push).
  if (bundle.liveFloor?.v3Snapshot) {
    const v3 = bundle.liveFloor.v3Snapshot;
    const syncAgeMin = computeMinutesSince(bundle.liveFloor.receivedAt, nowMs);
    const isDisconnected = syncAgeMin !== null && syncAgeMin >= staleThreshold;
    const health = resolveV3Health(v3);
    const isV3Outage = health.state === "outage";
    const onlineLagging = extractOnlineLaggingFenceNodes(bundle.liveFloor.nodes);
    const reconciledFence = reconcileDeadmanFenceLagState(
      bundle.deadman.fenceLaggingSince,
      bundle.deadman.fenceNotifiedNodes,
      onlineLagging,
      bundle.liveFloor.receivedAt || nowIso,
    );

    if (!isDisconnected && !isV3Outage) {
      const fenceThresholdMs = AUTOCAST_FENCE_LAG_DEADMAN_MINUTES * 60_000;
      const dueNodes: DueLaggingFenceNodeInfo[] = [];
      for (const item of onlineLagging) {
        const sinceIso = reconciledFence.fenceLaggingSince[item.nodeId] || nowIso;
        const sinceMs = Date.parse(sinceIso);
        const elapsedMs = Number.isFinite(sinceMs) ? Math.max(0, nowMs - sinceMs) : 0;
        const prevNotif = reconciledFence.fenceNotifiedNodes[item.nodeId];
        // Re-notify if the node was never alerted or its lagging sub-engine signature changed.
        if (elapsedMs > fenceThresholdMs && (!prevNotif || prevNotif.signature !== item.signature)) {
          dueNodes.push({ ...item, sinceIso, elapsedMs });
        }
      }

      if (dueNodes.length > 0) {
        const payload = buildFenceLagDeadmanPushPayload(dueNodes);
        let pushRes: { status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string } = {
          status: "skipped",
          targetSummary: "0 台设备",
          detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
        };
        if (space.alertsEnabled) {
          try {
            pushRes = await sendOwnerOnlyOplLinkAlert(env, space.tenantEmail, {
              eventType: "incident_open",
              serviceId: "autocast-version-fence",
              title: payload.title,
              summary: payload.summary,
              details: payload.details,
              occurredAt: nowIso,
              ...(opts?.apnsTransport ? { apnsTransport: opts.apnsTransport } : {}),
            });
          } catch {
            pushRes = { status: "failed", targetSummary: "OPL Link", detail: "版本栅栏落后推送发送异常" };
          }
        }

        const deliveryFailed = space.alertsEnabled && pushRes.status === "failed";
        const newEvent: AutoCastDeadmanEvent = {
          at: nowIso,
          kind: "version_fence_lagging",
          status: pushRes.status,
          summary: payload.title,
          detail: pushRes.detail,
        };
        await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
          env,
          space.tenantSub,
          VAULT_DEADMAN_KEY,
          AUTOCAST_HISTORY_TTL_SEC,
          nowMs,
          (latestRaw) => {
            const cur = latestRaw ?? defaultAutoCastDeadman();
            const curFence = reconcileDeadmanFenceLagState(
              cur.fenceLaggingSince,
              cur.fenceNotifiedNodes,
              onlineLagging,
              bundle.liveFloor?.receivedAt || nowIso,
            );
            const nextNotified = { ...curFence.fenceNotifiedNodes };
            if (!deliveryFailed) {
              for (const d of dueNodes) {
                nextNotified[d.nodeId] = { alertedAt: nowIso, signature: d.signature };
              }
            }
            const preserveHigherAlert =
              !deliveryFailed && cur.status === "alerting" && Boolean(cur.reason) && cur.reason !== "version_fence_lagging";
            return withDeadmanFenceFields(
              {
                status: deliveryFailed || preserveHigherAlert ? cur.status : "alerting",
                reason: deliveryFailed || preserveHigherAlert ? cur.reason : "version_fence_lagging",
                alertSince:
                  deliveryFailed || preserveHigherAlert
                    ? cur.alertSince
                    : cur.reason === "version_fence_lagging" && cur.alertSince
                      ? cur.alertSince
                      : payload.earliestSinceIso,
                lastAlertAt: deliveryFailed || preserveHigherAlert ? cur.lastAlertAt : nowIso,
                lastRecoveryAt: cur.lastRecoveryAt,
                recentEvents: appendDeadmanEvent(cur.recentEvents, newEvent),
              },
              curFence.fenceLaggingSince,
              nextNotified,
            );
          },
        );
        invalidateStatusCache(env.DB);
        return;
      }

      const casRes = await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
        env,
        space.tenantSub,
        VAULT_DEADMAN_KEY,
        AUTOCAST_HISTORY_TTL_SEC,
        nowMs,
        (latestRaw) => {
          const cur = latestRaw ?? defaultAutoCastDeadman();
          const curFence = reconcileDeadmanFenceLagState(
            cur.fenceLaggingSince,
            cur.fenceNotifiedNodes,
            onlineLagging,
            bundle.liveFloor?.receivedAt || nowIso,
          );
          const hasActiveNotifiedFenceLag = Object.keys(curFence.fenceNotifiedNodes).length > 0;
          if (cur.status === "alerting") {
            if (hasActiveNotifiedFenceLag && cur.reason === "version_fence_lagging") {
              if (!curFence.changed) return null;
              return withDeadmanFenceFields(
                {
                  status: cur.status,
                  reason: cur.reason,
                  alertSince: cur.alertSince,
                  lastAlertAt: cur.lastAlertAt,
                  lastRecoveryAt: cur.lastRecoveryAt,
                  recentEvents: cur.recentEvents,
                },
                curFence.fenceLaggingSince,
                curFence.fenceNotifiedNodes,
              );
            }
            return withDeadmanFenceFields(
              {
                status: hasActiveNotifiedFenceLag ? "alerting" : "ok",
                reason: hasActiveNotifiedFenceLag ? "version_fence_lagging" : null,
                alertSince: hasActiveNotifiedFenceLag ? nowIso : null,
                lastAlertAt: cur.lastAlertAt,
                lastRecoveryAt: nowIso,
                recentEvents: appendDeadmanEvent(cur.recentEvents, {
                  at: nowIso,
                  kind: "recovered",
                  status: "skipped",
                  summary:
                    cur.reason === "version_fence_lagging"
                      ? "在线算力节点版本栅栏已恢复对齐或进入休眠"
                      : "V4 状态中枢遥测与健康态已恢复正常",
                  detail: health.subheadline,
                }),
              },
              curFence.fenceLaggingSince,
              curFence.fenceNotifiedNodes,
            );
          }
          if (!curFence.changed) return null;
          return withDeadmanFenceFields(
            {
              status: cur.status,
              reason: cur.reason,
              alertSince: cur.alertSince,
              lastAlertAt: cur.lastAlertAt,
              lastRecoveryAt: cur.lastRecoveryAt,
              recentEvents: cur.recentEvents,
            },
            curFence.fenceLaggingSince,
            curFence.fenceNotifiedNodes,
          );
        },
      );
      if (casRes.committed) {
        invalidateStatusCache(env.DB);
      }
      return;
    }

    if (bundle.deadman.status === "alerting" && bundle.deadman.reason !== "version_fence_lagging") return;

    const reason = isDisconnected ? "telemetry_disconnected" : "v3_health_outage";
    const subject = isDisconnected
      ? `[遥测中断] V4 状态中枢超过 ${Math.round(syncAgeMin ?? staleThreshold)} 分钟未上报 - OPL Status`
      : `[红线告警] ${health.headline} - OPL Status`;
    const title = isDisconnected ? "V4 状态中枢遥测同步中断" : health.headline;
    const summaryText = isDisconnected
      ? `已超过 ${Math.round(syncAgeMin ?? staleThreshold)} 分钟未收到 V4 状态中枢快照（最后接收：${bundle.liveFloor.receivedAt}）。`
      : health.subheadline;
    const details = isDisconnected
      ? [
          `最后接收时间：${bundle.liveFloor.receivedAt}`,
          `阈值：${staleThreshold} 分钟`,
        ]
      : [
          `触发原因：${health.reasons.join(", ") || "v3_outage"}`,
          `快照时间：${v3.generated_at}`,
        ];

    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
    };
    if (space.alertsEnabled) {
      try {
        alertRes = await sendOwnerOnlyHomeInfraAlert(env, space.tenantEmail, {
          kind: "stale_alert",
          subject,
          title,
          summary: summaryText,
          details,
          occurredAt: nowIso,
        });
      } catch {
        alertRes = { status: "failed", detail: "V4 告警发送异常" };
      }
    }

    const deliveryFailed = space.alertsEnabled && alertRes.status === "failed";
    const newEvent: AutoCastDeadmanEvent = {
      at: nowIso,
      kind: "job_stalled",
      status: alertRes.status,
      summary: title,
      detail: alertRes.detail,
    };
    await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
      env,
      space.tenantSub,
      VAULT_DEADMAN_KEY,
      AUTOCAST_HISTORY_TTL_SEC,
      nowMs,
      (latestRaw) => {
        const cur = latestRaw ?? defaultAutoCastDeadman();
        const curFence = reconcileDeadmanFenceLagState(
          cur.fenceLaggingSince,
          cur.fenceNotifiedNodes,
          onlineLagging,
          bundle.liveFloor?.receivedAt || nowIso,
        );
        const alreadyNonFenceAlerting =
          cur.status === "alerting" && cur.reason !== "version_fence_lagging";
        return withDeadmanFenceFields(
          {
            status: deliveryFailed ? cur.status : "alerting",
            reason: deliveryFailed ? cur.reason : alreadyNonFenceAlerting ? cur.reason : reason,
            alertSince:
              deliveryFailed || alreadyNonFenceAlerting
                ? cur.alertSince
                : isDisconnected
                  ? bundle.liveFloor!.receivedAt
                  : v3.generated_at || nowIso,
            lastAlertAt: deliveryFailed || alreadyNonFenceAlerting ? cur.lastAlertAt : nowIso,
            lastRecoveryAt: cur.lastRecoveryAt,
            recentEvents: appendDeadmanEvent(cur.recentEvents, newEvent),
          },
          curFence.fenceLaggingSince,
          curFence.fenceNotifiedNodes,
        );
      },
    );
    invalidateStatusCache(env.DB);
    return;
  }

  const pub = bundle.publish;
  if (!pub) return;

  if (pub.runner.state !== "running" && pub.runner.state !== "stalled") {
    return;
  }

  const lastRef = pub.runner.lastActivityAt || pub.receivedAt;
  const ageMin = computeMinutesSince(lastRef, nowMs);
  const isStalled =
    pub.runner.state === "stalled" ||
    (ageMin !== null && ageMin >= staleThreshold);
  if (!isStalled || bundle.deadman.status === "alerting") return;

  const batchInfo = pub.runner.batchLabel || pub.runner.activeScript || "发布批次";
  const stallMin = Math.round(ageMin ?? staleThreshold);
  const summaryText = `${pub.collectorHost} 上的活跃发布任务「${batchInfo}」已超过 ${stallMin} 分钟无进度推进。`;

  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
  };
  if (space.alertsEnabled) {
    try {
      alertRes = await sendOwnerOnlyHomeInfraAlert(env, space.tenantEmail, {
        kind: "stale_alert",
        subject: `[卡死告警] 内容发布批次停滞 (${stallMin}m) - OPL Status`,
        title: "活跃发布批次停滞告警",
        summary: summaryText,
        details: [
          `发布主机：${pub.collectorHost}`,
          `活跃任务：${batchInfo}${pub.runner.currentItem ? ` · 当前条目 ${pub.runner.currentItem}` : ""}`,
          `最后活跃：${lastRef}`,
          `门禁状态：caffeinate=${pub.gates.caffeinateActive ? "运行中" : "未运行"} · CDP守护=${pub.gates.opencliDaemonActive ? "在线" : "离线"}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "卡死告警发送异常" };
    }
  }

  const stallDeliveryFailed = space.alertsEnabled && alertRes.status === "failed";
  const stallEvent: AutoCastDeadmanEvent = {
    at: nowIso,
    kind: "job_stalled",
    status: alertRes.status,
    summary: `${batchInfo} 停滞超过 ${stallMin} 分钟`,
    detail: alertRes.detail,
  };
  await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
    env,
    space.tenantSub,
    VAULT_DEADMAN_KEY,
    AUTOCAST_HISTORY_TTL_SEC,
    nowMs,
    (latestRaw) => {
      const cur = latestRaw ?? defaultAutoCastDeadman();
      const alreadyAlerting = cur.status === "alerting";
      return {
        ...cur,
        status: stallDeliveryFailed ? cur.status : "alerting",
        reason: stallDeliveryFailed || alreadyAlerting ? cur.reason : "job_stalled",
        alertSince: stallDeliveryFailed || alreadyAlerting ? cur.alertSince : lastRef,
        lastAlertAt: stallDeliveryFailed || alreadyAlerting ? cur.lastAlertAt : nowIso,
        lastRecoveryAt: cur.lastRecoveryAt,
        recentEvents: appendDeadmanEvent(cur.recentEvents, stallEvent),
      };
    },
  );
  invalidateStatusCache(env.DB);
}

export async function evaluateAutoCastDeadman(
  env: Env,
  nowIso: string,
  opts?: { apnsTransport?: ApnsHttpTransport },
): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;
  const spaces = await listAllTenantSpaces(env.DB);
  for (const space of spaces) {
    await evaluateSingleTenantAutoCastDeadman(env, space, nowMs, nowIso, opts);
  }
}

export async function handleTestAutoCastAlert(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, session, nowIso);
  const recipientEmail =
    session.notificationEmailVerified && session.notificationEmail
      ? session.notificationEmail
      : target.tenantEmail;
  const bundle = await readTenantAutoCastBundle(env, target.tenantSub, nowIso);
  const staleMin = target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;
  const v3Proj =
    bundle.liveFloor && bundle.liveFloor.v3Snapshot
      ? projectV3AutoCastView(
          target,
          bundle.liveFloor,
          bundle.liveFloor.v3Snapshot,
          bundle.history,
          bundle.deadman,
          staleMin,
          nowMs,
        )
      : null;
  const rec = v3Proj ?? reconcileAutoCastSnapshots(bundle.production, bundle.publish, nowMs, staleMin);
  const acctCount = rec.matrix?.accounts.length ?? 0;
  const topicCount = rec.matrix?.topicDomains.length ?? 0;

  const result = await sendOwnerOnlyHomeInfraAlert(env, recipientEmail, {
    kind: "test",
    subject: "[测试] 内容矩阵产线监控告警通道验证 - OPL Status",
    title: "内容矩阵产线总控告警验证",
    summary: `由租户 ${session.email} 触发的产线告警连通性验证（仅投递至你的专属邮件与 OPL Link HPKE 加密推送）。`,
    details: [
      `租户隔离：owner_sub=${target.tenantSub}（AES-256-GCM 密文金库）`,
      `纳管账号：${acctCount} 个 · 主题域：${topicCount} 个`,
      `正式已交付：${rec.funnel.totalSeries} 季 / ${rec.funnel.sealedEpisodes} 集`,
      `线上已核验：${rec.funnel.liveTotalEpisodes} 集（对齐 ${rec.funnel.liveAlignedEpisodes} 集）`,
      `智能静默策略：仅在 V4 状态中枢遥测中断 ≥${staleMin} 分钟或中枢报告 outage 时推送`,
    ],
    occurredAt: nowIso,
  });

  const testEvent: AutoCastDeadmanEvent = {
    at: nowIso,
    kind: "test",
    status: result.status,
    summary: `产线监控告警测试（仅 ${recipientEmail}）`,
    detail: result.detail,
  };
  const casRes = await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
    env,
    target.tenantSub,
    VAULT_DEADMAN_KEY,
    AUTOCAST_HISTORY_TTL_SEC,
    nowMs,
    (latestRaw) => {
      const cur = latestRaw ?? defaultAutoCastDeadman();
      return {
        ...cur,
        recentEvents: appendDeadmanEvent(cur.recentEvents, testEvent),
      };
    },
  );
  const nextDeadman = casRes.value ?? {
    ...bundle.deadman,
    recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, testEvent),
  };
  invalidateStatusCache(env.DB);
  return jsonResponse({ ok: true, result, deadman: nextDeadman });
}

