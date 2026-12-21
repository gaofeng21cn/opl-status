import { computeConfiguredFixedMonthlyCny, MONITORED_HOSTS, TENCENT_STATIC_BASELINE } from "../catalog.ts";
import { federateTencentBillingViaEdge } from "../edge/federation.ts";
import { getBillingSnapshot, upsertBillingSnapshot } from "../storage.ts";
import type {
  Env,
  TencentBalanceAnchor,
  TencentBalanceSourceMode,
  TencentBillingSnapshot,
  TencentTrafficPackageItem,
} from "../types.ts";

function roundCny(value: number): number {
  return Math.round(value * 100) / 100;
}

const TENCENT_BILLING_HOST = "billing.tencentcloudapi.com";
const TENCENT_BILLING_SERVICE = "billing";
const TENCENT_BILLING_VERSION = "2018-07-09";
const TENCENT_LIGHTHOUSE_HOST = "lighthouse.tencentcloudapi.com";
const TENCENT_LIGHTHOUSE_SERVICE = "lighthouse";
const TENCENT_LIGHTHOUSE_VERSION = "2020-03-24";

function getConfiguredLighthouseTargets(): Array<{ hostId: string; instanceId: string; region: string }> {
  return MONITORED_HOSTS.filter((h) => Boolean(h.lighthouse)).map((h) => ({
    hostId: h.id,
    instanceId: h.lighthouse!.instanceId,
    region: h.lighthouse!.region,
  }));
}

async function sha256HexStr(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256(keyBytes: Uint8Array<ArrayBuffer> | string, msg: string): Promise<Uint8Array<ArrayBuffer>> {
  const rawKey: Uint8Array<ArrayBuffer> =
    typeof keyBytes === "string" ? new TextEncoder().encode(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey("raw", rawKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return new Uint8Array(sig);
}

export async function signTencentTc3Request(params: {
  secretId: string;
  secretKey: string;
  service: string;
  host: string;
  action: string;
  version: string;
  payloadJson: string;
  timestampSec: number;
}): Promise<{ authorization: string; date: string; timestamp: string }> {
  const timestamp = String(params.timestampSec);
  const date = new Date(params.timestampSec * 1000).toISOString().slice(0, 10);
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${params.host}\nx-tc-action:${params.action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const hashedPayload = await sha256HexStr(params.payloadJson);
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join("\n");

  const credentialScope = `${date}/${params.service}/tc3_request`;
  const hashedCanonical = await sha256HexStr(canonicalRequest);
  const stringToSign = ["TC3-HMAC-SHA256", timestamp, credentialScope, hashedCanonical].join("\n");

  const kDate = await hmacSha256(`TC3${params.secretKey}`, date);
  const kService = await hmacSha256(kDate, params.service);
  const kSigning = await hmacSha256(kService, "tc3_request");
  const sigBytes = await hmacSha256(kSigning, stringToSign);
  const signature = [...sigBytes].map((b) => b.toString(16).padStart(2, "0")).join("");

  const authorization = `TC3-HMAC-SHA256 Credential=${params.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, date, timestamp };
}

async function callTencentApi<T>(params: {
  secretId: string;
  secretKey: string;
  service: string;
  host: string;
  version: string;
  action: string;
  payload: Record<string, unknown>;
  region?: string;
  nowSec?: number;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const payloadJson = JSON.stringify(params.payload);
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const signed = await signTencentTc3Request({
    secretId: params.secretId,
    secretKey: params.secretKey,
    service: params.service,
    host: params.host,
    action: params.action,
    version: params.version,
    payloadJson,
    timestampSec: nowSec,
  });

  const headers: Record<string, string> = {
    Authorization: signed.authorization,
    "Content-Type": "application/json; charset=utf-8",
    Host: params.host,
    "X-TC-Action": params.action,
    "X-TC-Version": params.version,
    "X-TC-Timestamp": signed.timestamp,
  };
  if (params.region) {
    headers["X-TC-Region"] = params.region;
  }

  const resp = await (params.fetchImpl ?? fetch)(`https://${params.host}/`, {
    method: "POST",
    headers,
    body: payloadJson,
    signal: AbortSignal.timeout(7000),
  });
  if (!resp.ok) {
    throw new Error(`Tencent ${params.action} HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    Response?: T & { Error?: { Code?: string; Message?: string } };
  };
  if (!data.Response) {
    throw new Error(`Tencent ${params.action} missing Response wrapper`);
  }
  if (data.Response.Error) {
    throw new Error(
      `Tencent ${params.action} error: ${data.Response.Error.Code ?? "ERR"} ${data.Response.Error.Message ?? ""}`,
    );
  }
  return data.Response;
}

async function callTencentBillingApi<T>(
  secretId: string,
  secretKey: string,
  action: string,
  payload: Record<string, unknown>,
  nowSec = Math.floor(Date.now() / 1000),
  fetchImpl?: typeof fetch,
): Promise<T> {
  return callTencentApi<T>({
    secretId,
    secretKey,
    service: TENCENT_BILLING_SERVICE,
    host: TENCENT_BILLING_HOST,
    version: TENCENT_BILLING_VERSION,
    action,
    payload,
    nowSec,
    fetchImpl,
  });
}

interface LighthouseTrafficPackagesResponse {
  InstanceTrafficPackageSet?: Array<{
    InstanceId?: string;
    TrafficPackageSet?: Array<{
      TrafficPackageId?: string;
      TrafficUsed?: number;
      TrafficPackageTotal?: number;
      TrafficPackageRemaining?: number;
      TrafficOverflow?: number;
      StartTime?: string;
      EndTime?: string;
      Status?: string;
    }>;
  }>;
}

export function parseLighthouseTrafficPackages(
  resp: LighthouseTrafficPackagesResponse,
  target: { hostId: string; instanceId: string; region: string },
): TencentTrafficPackageItem[] {
  const out: TencentTrafficPackageItem[] = [];
  for (const inst of resp.InstanceTrafficPackageSet ?? []) {
    if (inst.InstanceId && inst.InstanceId !== target.instanceId) continue;
    const pkgs = inst.TrafficPackageSet ?? [];
    if (pkgs.length === 0) continue;
    const activePkg = pkgs.find((p) => p.Status === "NETWORK_NORMAL") ?? pkgs[0]!;
    const totalBytes = Math.max(0, Number(activePkg.TrafficPackageTotal ?? 0));
    const usedBytes = Math.max(0, Number(activePkg.TrafficUsed ?? 0));
    const remainingBytes = Math.max(
      0,
      Number(activePkg.TrafficPackageRemaining ?? Math.max(0, totalBytes - usedBytes)),
    );
    const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    out.push({
      hostId: target.hostId,
      instanceId: inst.InstanceId || target.instanceId,
      region: target.region,
      totalBytes,
      usedBytes,
      remainingBytes,
      usedPct,
      startTime: activePkg.StartTime,
      endTime: activePkg.EndTime,
      status: activePkg.Status,
    });
  }
  return out;
}

export async function collectTencentTrafficPackages(
  secretId: string,
  secretKey: string,
  fetchImpl?: typeof fetch,
): Promise<TencentTrafficPackageItem[]> {
  if (!secretId || !secretKey) return [];
  const settled = await Promise.allSettled(
    getConfiguredLighthouseTargets().map(async (target) => {
      const resp = await callTencentApi<LighthouseTrafficPackagesResponse>({
        secretId,
        secretKey,
        service: TENCENT_LIGHTHOUSE_SERVICE,
        host: TENCENT_LIGHTHOUSE_HOST,
        version: TENCENT_LIGHTHOUSE_VERSION,
        action: "DescribeInstancesTrafficPackages",
        region: target.region,
        payload: { InstanceIds: [target.instanceId] },
        fetchImpl,
      });
      return parseLighthouseTrafficPackages(resp, target);
    }),
  );
  const items: TencentTrafficPackageItem[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") {
      items.push(...r.value);
    }
  }
  return items;
}

export function buildBaselineTencentSnapshot(env: Env, nowIso: string, lastError?: string): TencentBillingSnapshot {
  const budget = Number(env.TENCENT_MONTHLY_BUDGET_CNY || TENCENT_STATIC_BASELINE.monthlyBudgetCny) || 2500;
  return {
    updatedAt: nowIso,
    sourceMode: "baseline",
    balanceSourceMode: "baseline",
    spendSourceMode: "baseline",
    apiConfigured: Boolean(env.TENCENTCLOUD_BILLING_SECRET_ID && env.TENCENTCLOUD_BILLING_SECRET_KEY),
    lastError,
    month: nowIso.slice(0, 7),
    monthlyBudgetCny: budget,
    balanceCny: TENCENT_STATIC_BASELINE.balanceCny,
    monthSpendCny: TENCENT_STATIC_BASELINE.monthSpendCny,
    fixedMonthlyCny: computeConfiguredFixedMonthlyCny(),
    idleMonthlyCny: 0,
    productBreakdown: [],
    snapshotNote: TENCENT_STATIC_BASELINE.note,
  };
}

export interface TencentBillSummaryResponse {
  SummaryTotal?: {
    RealTotalCost?: string;
    CashPayAmount?: string;
    TotalCost?: string;
  };
  SummaryOverview?: Array<{
    BusinessCode?: string;
    BusinessCodeName?: string;
    RealTotalCost?: string;
  }>;
}

export function parseTencentBillSummary(billResp: TencentBillSummaryResponse): {
  monthSpendCny: number;
  cashSpendCny: number;
  products: Array<{ productName: string; realCostCny: number }>;
} {
  const products = (billResp.SummaryOverview ?? [])
    .map((item) => ({
      productName: (item.BusinessCodeName ?? "其他").trim(),
      realCostCny: roundCny(Number(item.RealTotalCost ?? 0)),
    }))
    .filter((p) => Number.isFinite(p.realCostCny) && Math.abs(p.realCostCny) >= 0.01)
    .sort((a, b) => b.realCostCny - a.realCostCny);

  const summaryTotalRaw = Number(billResp.SummaryTotal?.RealTotalCost ?? billResp.SummaryTotal?.TotalCost);
  const monthSpendCny = Number.isFinite(summaryTotalRaw)
    ? roundCny(summaryTotalRaw)
    : roundCny(products.reduce((acc, p) => acc + p.realCostCny, 0));

  const cashRaw = Number(
    billResp.SummaryTotal?.CashPayAmount ??
      billResp.SummaryTotal?.RealTotalCost ??
      billResp.SummaryTotal?.TotalCost,
  );
  const cashSpendCny = Number.isFinite(cashRaw) ? roundCny(cashRaw) : monthSpendCny;

  return { monthSpendCny, cashSpendCny, products };
}

function enumerateIntermediateMonths(startMonth: string, endMonthExclusive: string, maxMonths = 12): string[] {
  const startMatch = /^(\d{4})-(\d{2})$/.exec(startMonth);
  const endMatch = /^(\d{4})-(\d{2})$/.exec(endMonthExclusive);
  if (!startMatch || !endMatch) return [];
  let y = Number(startMatch[1]);
  let m = Number(startMatch[2]);
  const endY = Number(endMatch[1]);
  const endM = Number(endMatch[2]);
  const out: string[] = [];
  while ((y < endY || (y === endY && m < endM)) && out.length < maxMonths) {
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export function resolveTencentBalanceAnchor(
  existing: TencentBillingSnapshot | null,
  staticBaseline: Pick<
    typeof TENCENT_STATIC_BASELINE,
    "snapshotDate" | "balanceCny" | "month" | "monthSpendCny"
  > = TENCENT_STATIC_BASELINE,
): TencentBalanceAnchor | null {
  const configAnchor: TencentBalanceAnchor | null =
    staticBaseline.balanceCny > 0 || staticBaseline.monthSpendCny > 0
      ? {
          date: staticBaseline.snapshotDate,
          month: staticBaseline.month,
          balanceCny: roundCny(staticBaseline.balanceCny),
          monthSpendCny: roundCny(staticBaseline.monthSpendCny),
        }
      : null;

  let storedAnchor: TencentBalanceAnchor | null = existing?.balanceAnchor ?? null;
  if (
    !storedAnchor &&
    existing?.sourceMode === "manual_snapshot" &&
    typeof existing.balanceCny === "number" &&
    Number.isFinite(existing.balanceCny) &&
    typeof existing.monthSpendCny === "number" &&
    Number.isFinite(existing.monthSpendCny)
  ) {
    storedAnchor = {
      date: existing.updatedAt.slice(0, 10),
      month: existing.month,
      balanceCny: roundCny(existing.balanceCny),
      monthSpendCny: roundCny(existing.monthSpendCny),
    };
  }

  if (storedAnchor && configAnchor) {
    return storedAnchor.date >= configAnchor.date ? storedAnchor : configAnchor;
  }
  return storedAnchor ?? configAnchor;
}

export async function fetchLiveTencentBillingPayload(
  env: Env,
  nowIso: string,
  existing: TencentBillingSnapshot | null,
  fetchImpl?: typeof fetch,
): Promise<TencentBillingSnapshot> {
  const secretId = env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() ?? "";
  const secretKey = env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim() ?? "";
  const budget = Number(env.TENCENT_MONTHLY_BUDGET_CNY || TENCENT_STATIC_BASELINE.monthlyBudgetCny) || 2500;
  const month = nowIso.slice(0, 7);
  const fixedMonthlyCny = computeConfiguredFixedMonthlyCny();

  try {
    const [balResult, billResult, pkgResult] = await Promise.allSettled([
      callTencentBillingApi<{
        RealBalance?: number;
        Balance?: number;
        CashAccountBalance?: number;
        CreditAmount?: number;
      }>(secretId, secretKey, "DescribeAccountBalance", {}, undefined, fetchImpl),
      callTencentBillingApi<TencentBillSummaryResponse>(
        secretId,
        secretKey,
        "DescribeBillSummaryByProduct",
        {
          BeginTime: month,
          EndTime: month,
        },
        undefined,
        fetchImpl,
      ),
      collectTencentTrafficPackages(secretId, secretKey, fetchImpl),
    ]);

    if (balResult.status === "rejected" && billResult.status === "rejected") {
      throw billResult.reason;
    }

    const hasBalance = balResult.status === "fulfilled";
    const hasBill = billResult.status === "fulfilled";
    const parsedBill = hasBill
      ? parseTencentBillSummary(billResult.value)
      : {
          monthSpendCny: existing?.monthSpendCny ?? TENCENT_STATIC_BASELINE.monthSpendCny,
          cashSpendCny: existing?.monthSpendCny ?? TENCENT_STATIC_BASELINE.monthSpendCny,
          products: existing?.productBreakdown ?? [],
        };

    const settledMonthSpend: Record<string, number> = {
      ...(existing?.settledMonthSpend ?? {}),
    };

    let balanceCny: number;
    let balanceSourceMode: TencentBalanceSourceMode;
    let activeAnchor: TencentBalanceAnchor | undefined;
    let deltaSinceAnchor = 0;

    if (hasBalance) {
      balanceCny = roundCny(
        Number(
          balResult.value.RealBalance ??
            balResult.value.Balance ??
            balResult.value.CashAccountBalance ??
            0,
        ) / 100,
      );
      balanceSourceMode = "live_api";
      activeAnchor = {
        date: nowIso.slice(0, 10),
        month,
        balanceCny,
        monthSpendCny: parsedBill.cashSpendCny,
      };
    } else {
      const anchor = resolveTencentBalanceAnchor(existing);
      if (hasBill && anchor && anchor.month <= month) {
        activeAnchor = anchor;
        if (anchor.month === month) {
          deltaSinceAnchor = Math.max(0, roundCny(parsedBill.cashSpendCny - anchor.monthSpendCny));
        } else {
          const pastMonths = enumerateIntermediateMonths(anchor.month, month);
          for (const pastMonth of pastMonths) {
            if (settledMonthSpend[pastMonth] === undefined) {
              try {
                const pastResp = await callTencentBillingApi<TencentBillSummaryResponse>(
                  secretId,
                  secretKey,
                  "DescribeBillSummaryByProduct",
                  { BeginTime: pastMonth, EndTime: pastMonth },
                  undefined,
                  fetchImpl,
                );
                settledMonthSpend[pastMonth] = parseTencentBillSummary(pastResp).cashSpendCny;
              } catch {
                // Keep fail-open if historical month query transiently fails
              }
            }
          }
          const anchorMonthFinal = settledMonthSpend[anchor.month] ?? anchor.monthSpendCny;
          let totalDelta = Math.max(0, anchorMonthFinal - anchor.monthSpendCny) + parsedBill.cashSpendCny;
          for (const pastMonth of pastMonths) {
            if (pastMonth === anchor.month) continue;
            totalDelta += Math.max(0, settledMonthSpend[pastMonth] ?? 0);
          }
          deltaSinceAnchor = roundCny(Math.max(0, totalDelta));
        }
        balanceCny = roundCny(anchor.balanceCny - deltaSinceAnchor);
        balanceSourceMode = "bill_derived";
      } else if (
        existing?.sourceMode === "manual_snapshot" &&
        typeof existing.balanceCny === "number"
      ) {
        balanceCny = existing.balanceCny;
        balanceSourceMode = "manual_snapshot";
        activeAnchor = anchor ?? undefined;
      } else {
        balanceCny = existing?.balanceCny ?? TENCENT_STATIC_BASELINE.balanceCny;
        balanceSourceMode = existing?.balanceSourceMode ?? "baseline";
        activeAnchor = anchor ?? undefined;
      }
    }

    const spendSourceMode: TencentBillingSnapshot["spendSourceMode"] = hasBill
      ? "live_api"
      : existing?.spendSourceMode ?? (existing?.sourceMode === "manual_snapshot" ? "manual_snapshot" : "baseline");

    const snapshotNote = hasBill
      ? hasBalance
        ? `腾讯云 Billing API 实时同步（${month} 累计账单，余额单位已由分换算为元）`
        : balanceSourceMode === "bill_derived" && activeAnchor
          ? `腾讯云 Billing API 实时同步（${month} 净消耗 ¥${parsedBill.monthSpendCny.toFixed(2)}；可用余额按 ${activeAnchor.date} 实测 ¥${activeAnchor.balanceCny.toFixed(2)} 联动扣减账单净增 ¥${deltaSinceAnchor.toFixed(2)}）`
          : `腾讯云 Billing API 实时同步（${month} 净消耗 ¥${parsedBill.monthSpendCny.toFixed(2)}；余额沿用台账/手工校对，当前策略未含 finance:trade）`
      : `腾讯云余额 API 已同步；月账单查询降级沿用快照（${
          billResult.reason instanceof Error ? billResult.reason.message : "bill query failed"
        }）`;

    const trafficPackages =
      pkgResult.status === "fulfilled" && pkgResult.value.length > 0
        ? pkgResult.value
        : existing?.trafficPackages;

    return {
      updatedAt: nowIso,
      sourceMode: "live_api",
      balanceSourceMode,
      spendSourceMode,
      ...(activeAnchor ? { balanceAnchor: activeAnchor } : {}),
      ...(Object.keys(settledMonthSpend).length > 0 ? { settledMonthSpend } : {}),
      apiConfigured: true,
      month,
      monthlyBudgetCny: budget,
      balanceCny,
      monthSpendCny: parsedBill.monthSpendCny,
      fixedMonthlyCny,
      idleMonthlyCny: 0,
      productBreakdown: parsedBill.products,
      ...(trafficPackages && trafficPackages.length > 0 ? { trafficPackages } : {}),
      snapshotNote,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Tencent billing query failed";
    if (existing) {
      return {
        ...existing,
        apiConfigured: true,
        lastError: errMsg,
      };
    }
    return buildBaselineTencentSnapshot(env, nowIso, errMsg);
  }
}

export async function collectTencentBilling(
  env: Env,
  nowIso: string,
): Promise<TencentBillingSnapshot> {
  const secretId = env.TENCENTCLOUD_BILLING_SECRET_ID?.trim();
  const secretKey = env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim();
  const existing = await getBillingSnapshot<TencentBillingSnapshot>(env.DB, "tencent_cloud");

  if (!secretId || !secretKey) {
    const federated = await federateTencentBillingViaEdge(env, nowIso, existing);
    if (federated) {
      const targetTs = federated.sourceMode === "live_api" ? nowIso : federated.updatedAt;
      await upsertBillingSnapshot(env.DB, "tencent_cloud", federated.sourceMode, federated, targetTs);
      return federated;
    }
    if (existing && (existing.sourceMode === "manual_snapshot" || existing.sourceMode === "live_api")) {
      return existing;
    }
    const base = buildBaselineTencentSnapshot(env, nowIso);
    await upsertBillingSnapshot(env.DB, "tencent_cloud", "baseline", base, nowIso);
    return base;
  }

  const snapshot = await fetchLiveTencentBillingPayload(env, nowIso, existing);
  const persistTs = snapshot.lastError && existing ? existing.updatedAt : nowIso;
  await upsertBillingSnapshot(env.DB, "tencent_cloud", snapshot.sourceMode, snapshot, persistTs);
  return snapshot;
}
