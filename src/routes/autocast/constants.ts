import type { AutoCastNavSummary } from "../../types.ts";
import { INSTANCE_CONFIG } from "../../catalog.ts";
export { AUTOCAST_FENCE_LAG_DEADMAN_MINUTES } from "../autocast-formatters.ts";

export const VAULT_PROD_KEY = "autocast:prod";
export const VAULT_PUB_KEY = "autocast:pub";
export const VAULT_LIVE_FLOOR_KEY = "autocast:live_floor";
export const VAULT_HISTORY_KEY = "autocast:history";
export const VAULT_DEADMAN_KEY = "autocast:deadman";
export const VAULT_SUMMARY_KEY = "autocast:summary";
export const AUTOCAST_SNAPSHOT_TTL_SEC = 90 * 86_400;
export const AUTOCAST_HISTORY_TTL_SEC = 120 * 86_400;
export const AUTOCAST_NAV_CACHE_TTL_MS = 60_000;
export const DEFAULT_AUTOCAST_STALE_MINUTES: number = INSTANCE_CONFIG.autoCast?.staleRunningMinutes ?? 20;

export const autoCastNavFallbackCache = new WeakMap<
  D1Database,
  Map<string, { value: AutoCastNavSummary | null; cachedUntilMs: number }>
>();
