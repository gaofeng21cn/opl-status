import { dispatchIncidentTransitions, upsertPushBindTarget } from "../alerts/dispatcher.ts";
import { normalizeConfiguredHostId, SERVICES } from "../catalog.ts";
import { processHostNetworkTelemetry } from "../collectors/host-network.ts";
import { normalizeTelemetryCollectedAt, recordChecksAndIncidents, upsertHostSnapshot } from "../storage.ts";
import type { Env, HostTelemetryPayload, ServiceCheckRecord } from "../types.ts";
import { jsonResponse, parsePushDeviceCredentials, requireBearerToken } from "./http.ts";
import { purgePublicStatusCaches } from "./status.ts";

export async function ingestNormalizedHostPayload(
  body: HostTelemetryPayload,
  env: Env,
  nowIso: string,
  ctx?: ExecutionContext,
  opts: { skipAlertDispatch?: boolean } = {},
): Promise<{ hostId: string; receivedAt: string }> {
  const normalizedHostId = normalizeConfiguredHostId(body.hostId);
  const baseNormalized: HostTelemetryPayload = {
    ...body,
    hostId: normalizedHostId,
    collectedAt: body.collectedAt || nowIso,
  };
  const { payload: normalized, transitions: netTransitions } = await processHostNetworkTelemetry(
    env.DB,
    normalizedHostId,
    baseNormalized.region,
    baseNormalized,
    nowIso,
  );
  await upsertHostSnapshot(env.DB, normalized, nowIso);

  const allTransitions = [...netTransitions];
  if (normalized.probes) {
    const pushServices = SERVICES.filter(
      (s) => s.kind === "push_probe" && s.pushHost === normalized.hostId && Boolean(s.pushProbeKey),
    );
    const records: ServiceCheckRecord[] = [];
    for (const svc of pushServices) {
      const p = normalized.probes[svc.pushProbeKey!];
      if (!p) continue;
      const ok = Boolean(p.ok);
      records.push({
        serviceId: svc.id,
        checkedAt: normalized.collectedAt,
        ok,
        state: ok ? "operational" : "outage",
        statusCode: Number(p.code ?? (ok ? 200 : 0)),
        latencyMs: Number(p.ms ?? 0),
        detail: {
          via: `${normalized.hostId}-local-probe`,
          memAvailableMib: normalized.host.memAvailableMib,
        },
      });
    }
    if (records.length > 0) {
      const probeTransitions = await recordChecksAndIncidents(env.DB, records, nowIso);
      allTransitions.push(...probeTransitions);
    }
  }

  if (!opts.skipAlertDispatch && allTransitions.length > 0) {
    try {
      await dispatchIncidentTransitions(env, allTransitions, nowIso);
    } catch {
      // Fail-open alert dispatching
    }
  }

  purgePublicStatusCaches(env.DB, ctx, env);
  return { hostId: normalized.hostId, receivedAt: nowIso };
}

export async function handleIngestHost(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const authError = await requireBearerToken(request, env.INGEST_TOKEN?.trim() || "");
  if (authError) return authError;

  let body: HostTelemetryPayload;
  try {
    body = (await request.json()) as HostTelemetryPayload;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (!body || !body.hostId || !body.region || !body.host) {
    return jsonResponse({ error: "missing_required_fields" }, 400);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const collectedCheck = normalizeTelemetryCollectedAt(body.collectedAt, nowMs);
  if (collectedCheck.invalid) {
    return jsonResponse({ error: "invalid_collected_at" }, 400);
  }
  if (collectedCheck.clamped) {
    return jsonResponse({ error: "future_collected_at" }, 400);
  }
  const normalizedBody: HostTelemetryPayload = {
    ...body,
    collectedAt: collectedCheck.iso,
  };
  const res = await ingestNormalizedHostPayload(normalizedBody, env, nowIso, ctx);
  return jsonResponse({ ok: true, hostId: res.hostId, receivedAt: res.receivedAt });
}

export async function handleIngestOplLinkPush(request: Request, env: Env): Promise<Response> {
  const authError = await requireBearerToken(request, env.INGEST_TOKEN?.trim() || "");
  if (authError) return authError;

  let body: { id?: string; name?: string; apnsToken?: string; publicKey?: string; sandbox?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const parsedCreds = parsePushDeviceCredentials(body.apnsToken, body.publicKey);
  if (!parsedCreds.ok) return parsedCreds.response;
  const { apnsToken, publicKey } = parsedCreds;

  const nowIso = new Date().toISOString();
  const targetId = String(body.id ?? "").trim() || `ios-${apnsToken.slice(0, 8)}`;
  const targetName = String(body.name ?? "iPhone").trim().slice(0, 60) || "iPhone";
  const nextSettings = await upsertPushBindTarget(
    env,
    {
      id: targetId,
      name: targetName,
      apnsToken,
      publicKey,
      sandbox: Boolean(body.sandbox),
      source: "ingest",
    },
    "ingest:opl-link-push",
    nowIso,
  );
  return jsonResponse({ ok: true, id: targetId, targetCount: nextSettings.oplLinkPush.targets.length });
}
