import { INSTANCE_CONFIG, SERVICES } from "../catalog.ts";
import { getHostSnapshot, getKvCache, recordChecksAndIncidents, setKvCache, upsertHostSnapshot } from "../storage.ts";
import type { Env, HostTelemetryPayload, IncidentTransition, ServiceCheckRecord } from "../types.ts";

interface GitHubRunnerEntry {
  id: number;
  name: string;
  os: string;
  status: string;
  busy: boolean;
  labels: Array<{ name: string }>;
}

export async function collectGitHubRunners(
  env: Env,
  nowIso: string,
  forceRefresh = false,
): Promise<{
  configured: boolean;
  reposChecked: number;
  runners: Array<{ repo: string; id: number; name: string; status: string; busy: boolean; labels: string[] }>;
  transitions: IncidentTransition[];
  error?: string;
}> {
  const token = env.GITHUB_RUNNERS_TOKEN?.trim();
  const repos = env.GITHUB_RUNNER_REPOS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!token || repos.length === 0) {
    const existing = await getHostSnapshot(env.DB, INSTANCE_CONFIG.gcpSummaryStrip.runnerSnapshotId);
    if (existing?.verdict !== "UNCONFIGURED") {
      await upsertHostSnapshot(
        env.DB,
        {
          hostId: INSTANCE_CONFIG.gcpSummaryStrip.runnerSnapshotId,
          region: "gcp",
          collectedAt: nowIso,
          verdict: "UNCONFIGURED",
          host: {
            load1: 0,
            load5: 0,
            load15: 0,
            memTotalMib: 0,
            memAvailableMib: 0,
            memUsedMib: 0,
            diskFreeGib: 0,
            diskUsedPct: 0,
          },
          alerts: { info: "GITHUB_RUNNERS_TOKEN 未配置（可选只读 PAT）" },
        },
        nowIso,
      );
    }
    return { configured: false, reposChecked: 0, runners: [], transitions: [] };
  }

  const cacheKey = "gh:runners:latest";
  if (!forceRefresh) {
    const cached = await getKvCache<{
      runners: Array<{ repo: string; id: number; name: string; status: string; busy: boolean; labels: string[] }>;
    }>(env.DB, cacheKey, nowIso);
    if (cached) {
      return { configured: true, reposChecked: repos.length, runners: cached.runners, transitions: [] };
    }
  }

  const allRunners: Array<{ repo: string; id: number; name: string; status: string; busy: boolean; labels: string[] }> = [];
  const errors: string[] = [];

  for (const repo of repos) {
    try {
      const resp = await fetch(`https://api.github.com/repos/${repo}/actions/runners?per_page=50`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "opl-status/1.0",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        errors.push(`${repo}: HTTP ${resp.status}`);
        continue;
      }
      const data = (await resp.json()) as { runners?: GitHubRunnerEntry[] };
      for (const r of data.runners ?? []) {
        allRunners.push({
          repo,
          id: r.id,
          name: r.name,
          status: r.status,
          busy: Boolean(r.busy),
          labels: (r.labels ?? []).map((l) => l.name),
        });
      }
    } catch (err) {
      errors.push(`${repo}: ${err instanceof Error ? err.message : "fetch failed"}`);
    }
  }

  if (errors.length === 0 && allRunners.length > 0) {
    await setKvCache(env.DB, cacheKey, { runners: allRunners }, 840);
  }

  let transitions: IncidentTransition[] = [];
  const runnerChecks: ServiceCheckRecord[] = [];
  for (const svc of SERVICES.filter((s) => s.kind === "github_runner")) {
    const needle = (svc.runnerMatch || svc.endpoint || svc.id).toLowerCase();
    const matched = allRunners.find((r) => r.name.toLowerCase().includes(needle));
    if (!matched) continue;
    const ok = matched.status === "online";
    runnerChecks.push({
      serviceId: svc.id,
      checkedAt: nowIso,
      ok,
      state: ok ? "operational" : "outage",
      statusCode: ok ? 200 : 503,
      latencyMs: 0,
      detail: {
        runnerName: matched.name,
        status: matched.status,
        busy: matched.busy,
        labels: matched.labels,
      },
    });
  }
  if (runnerChecks.length > 0) {
    transitions = await recordChecksAndIncidents(env.DB, runnerChecks, nowIso);
  }

  const snapshot: HostTelemetryPayload = {
    hostId: INSTANCE_CONFIG.gcpSummaryStrip.runnerSnapshotId,
    region: "gcp",
    collectedAt: nowIso,
    verdict: errors.length > 0 ? "DEGRADED" : "OK",
    host: {
      load1: allRunners.filter((r) => r.busy).length,
      load5: allRunners.filter((r) => r.status === "online").length,
      load15: allRunners.length,
      memTotalMib: 0,
      memAvailableMib: 0,
      memUsedMib: 0,
      diskFreeGib: 0,
      diskUsedPct: 0,
    },
    containers: Object.fromEntries(
      allRunners.map((r) => [
        `${r.repo.split("/")[1] ?? r.repo}:${r.name}`,
        {
          running: r.status === "online",
          health: r.busy ? "busy" : r.status,
          restarts: 0,
          oomKilled: false,
        },
      ]),
    ),
    alerts: errors.length > 0 ? { fetch_error: errors.join("; ") } : {},
  };
  await upsertHostSnapshot(env.DB, snapshot, nowIso);

  return {
    configured: true,
    reposChecked: repos.length,
    runners: allRunners,
    transitions,
    error: errors.length > 0 ? errors.join("; ") : undefined,
  };
}
