export const CLOUD_TOPO_COLLAPSED_STORAGE_KEY = "opl_status_cloud_topo_collapsed_v1";
export const HOME_TAB_ORDER_STORAGE_KEY = "opl_status_home_tab_order_v1";
export const COMPUTE_FOLD_OPEN_STORAGE_KEY = "opl_status_compute_fold_open_v1";
export const AUTOCAST_LIVE_ALERTS_STORAGE_KEY = "opl-autocast-live-alerts";

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadCloudTopoCollapsed(): boolean {
  try {
    return safeStorage()?.getItem(CLOUD_TOPO_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function persistCloudTopoCollapsed(collapsed: boolean): void {
  try {
    safeStorage()?.setItem(CLOUD_TOPO_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadHomeTabOrder(): string[] {
  try {
    const raw = safeStorage()?.getItem(HOME_TAB_ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function persistHomeTabOrder(order: string[]): void {
  try {
    const store = safeStorage();
    if (!store) return;
    if (order.length === 0) {
      store.removeItem(HOME_TAB_ORDER_STORAGE_KEY);
    } else {
      store.setItem(HOME_TAB_ORDER_STORAGE_KEY, JSON.stringify(order));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadComputeFoldOpen(): boolean | undefined {
  try {
    const raw = safeStorage()?.getItem(COMPUTE_FOLD_OPEN_STORAGE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
    return undefined;
  } catch {
    return undefined;
  }
}

export function persistComputeFoldOpen(open: boolean): void {
  try {
    safeStorage()?.setItem(COMPUTE_FOLD_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadAutoCastLiveAlertsEnabled(): boolean {
  try {
    return safeStorage()?.getItem(AUTOCAST_LIVE_ALERTS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function persistAutoCastLiveAlertsEnabled(enabled: boolean): void {
  try {
    safeStorage()?.setItem(AUTOCAST_LIVE_ALERTS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
