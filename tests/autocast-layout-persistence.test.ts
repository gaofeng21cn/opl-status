import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeV3SnapshotToLiveFloor, projectV3AutoCastView } from "../src/routes/autocast/v3-projection.ts";
import type { AutoCastStoredLiveFloorSnapshot, AutoCastV3DashboardSnapshot } from "../src/types.ts";
import { type AutoCastPageState, renderAutoCastPage } from "../web/views/autocast.ts";
import {
  DEFAULT_FACTORY_CARD_ORDER,
  DEFAULT_FACTORY_COLLAPSED_CARDS,
  FACTORY_COLLAPSED_STORAGE_KEY,
  FACTORY_ORDER_STORAGE_KEY,
  clearPersistedFactoryLayout,
  loadPersistedFactoryCardOrder,
  loadPersistedFactoryCollapsedCards,
  persistFactoryLayout,
} from "../web/views/autocast-live-floor/layout-state.ts";

class MemoryStorage {
  private readonly store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  } else {
    (globalThis as { localStorage?: Storage }).localStorage = origLocalStorage;
  }
});

function buildMinimalAutoCastView() {
  const snap: AutoCastV3DashboardSnapshot = {
    schema: "opl.autocast.dashboard_snapshot.v3",
    schema_version: "3.3.0",
    generated_at: "2026-12-29T03:00:00Z",
    window_min: 60,
    invariants_ok: true,
    conservation_check: {
      total_active: 10,
      aligned_count: 8,
      vault_pending_count: 0,
      live_pending_count: 2,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 10,
      zero_duplicate_active_leases: true,
      ok: true,
    },
    queue_depth: {
      vault_pending: 0,
      live_pending: 2,
      active_leases: 0,
      quarantined: 0,
    },
    accounts: {
      acct_demo: {
        account_id: "acct_demo",
        display_name: "Demo Studio",
        display_name_en: "Demo Studio",
        series_count: 1,
        total_active: 10,
        aligned_count: 8,
        vault_pending_count: 0,
        live_pending_count: 2,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: { publish_new: 2 },
      },
    },
    throughput: {
      window_min: 60,
      committed_stages: 0,
      published_acks: 0,
      ep_per_hour: 0,
      by_action: {},
    },
    quarantined_top: [],
    nodes: [
      {
        node_id: "NODE-01",
        role: "state-hub+render",
        status: "online",
        slots: { render_ok: true, render_busy: 0, render_total: 4 },
        last_seen_at: "2026-12-29T02:59:50Z",
      },
    ],
    alerts: [],
  };
  const nowIso = "2026-12-29T03:00:05Z";
  const lfPayload = normalizeV3SnapshotToLiveFloor(snap as unknown as Record<string, unknown>, nowIso)!;
  expect(lfPayload).not.toBeNull();
  const storedLf: AutoCastStoredLiveFloorSnapshot = {
    ...lfPayload,
    receivedAt: nowIso,
  };
  return projectV3AutoCastView(
    { tenantSub: "sub-test", tenantEmail: "ops@internal.test" },
    storedLf,
    snap,
    [],
    { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    20,
    Date.parse(nowIso),
  );
}

function makeMockRoot(): HTMLElement {
  return {
    innerHTML: "",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  } as unknown as HTMLElement;
}

describe("AutoCast Live Floor card layout persistence & default order", () => {
  it("keeps web/app.ts reading persisted layout through layout-state single-source helpers", () => {
    const appPath = path.resolve(process.cwd(), "web/app.ts");
    const appSrc = fs.readFileSync(appPath, "utf8");
    expect(appSrc).not.toMatch(/opl-autocast-factory-order-v\d+/);
    expect(appSrc).not.toMatch(/opl-autocast-factory-collapsed-v\d+/);
    expect(appSrc).toContain("factoryCardOrder: loadPersistedFactoryCardOrder()");
    expect(appSrc).toContain("factoryCollapsedCards: loadPersistedFactoryCollapsedCards()");
  });

  it("places workloads first in L1 ahead of v3_plane and expanded by default", () => {
    const alertsIdx = DEFAULT_FACTORY_CARD_ORDER.indexOf("alerts");
    const workloadsIdx = DEFAULT_FACTORY_CARD_ORDER.indexOf("workloads");
    const v3Idx = DEFAULT_FACTORY_CARD_ORDER.indexOf("v3_plane");
    const conveyorIdx = DEFAULT_FACTORY_CARD_ORDER.indexOf("conveyor");
    const nodesIdx = DEFAULT_FACTORY_CARD_ORDER.indexOf("nodes");

    expect(workloadsIdx).toBeGreaterThan(alertsIdx);
    expect(workloadsIdx).toBeLessThan(v3Idx);
    expect(v3Idx).toBeLessThan(conveyorIdx);
    expect(v3Idx).toBeLessThan(nodesIdx);
    expect(DEFAULT_FACTORY_COLLAPSED_CARDS).not.toContain("workloads");
  });

  it("round-trips custom order and collapsed cards (including empty expand-all array) across simulated reload", () => {
    const mem = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = mem;

    const customOrder = ["nodes", "workloads", "conveyor", "v3_plane"];
    const saveState: AutoCastPageState = {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
      factoryCardOrder: customOrder,
      factoryCollapsedCards: ["workloads", "conveyor"],
    };
    persistFactoryLayout(saveState);

    expect(mem.getItem(FACTORY_ORDER_STORAGE_KEY)).toBe(JSON.stringify(customOrder));
    expect(mem.getItem(FACTORY_COLLAPSED_STORAGE_KEY)).toBe(JSON.stringify(["workloads", "conveyor"]));

    const reloadedState: AutoCastPageState = {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
      factoryCardOrder: loadPersistedFactoryCardOrder(),
      factoryCollapsedCards: loadPersistedFactoryCollapsedCards(),
    };
    const root = makeMockRoot();
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-29T03:00:00Z", autoCast: buildMinimalAutoCastView() },
      reloadedState,
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    const html = root.innerHTML;
    expect(html.indexOf('id="ac-lf-card-nodes"')).toBeLessThan(html.indexOf('id="ac-lf-card-workloads"'));
    expect(html.indexOf('id="ac-lf-card-workloads"')).toBeLessThan(html.indexOf('id="ac-lf-card-conveyor"'));
    expect(html.indexOf('id="ac-lf-card-conveyor"')).toBeLessThan(html.indexOf('id="ac-lf-card-v3_plane"'));
    expect(html).toMatch(/id="ac-lf-card-workloads"[^>]*is-collapsed/);
    expect(html).toMatch(/id="ac-lf-card-conveyor"[^>]*is-collapsed/);

    // Empty collapsed array represents explicit "Expand All" and must persist
    persistFactoryLayout({ ...reloadedState, factoryCollapsedCards: [] });
    expect(loadPersistedFactoryCollapsedCards()).toEqual([]);
  });

  it("clears current and legacy v1/v2 storage keys on reset", () => {
    const mem = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = mem;

    mem.setItem(FACTORY_ORDER_STORAGE_KEY, JSON.stringify(["nodes"]));
    mem.setItem(FACTORY_COLLAPSED_STORAGE_KEY, JSON.stringify(["nodes"]));
    mem.setItem("opl-autocast-factory-order-v1", JSON.stringify(["pools"]));
    mem.setItem("opl-autocast-factory-collapsed-v1", JSON.stringify(["pools"]));
    mem.setItem("opl-autocast-factory-order-v2", JSON.stringify(["preprod"]));
    mem.setItem("opl-autocast-factory-collapsed-v2", JSON.stringify(["preprod"]));

    clearPersistedFactoryLayout();

    expect(mem.length).toBe(0);
    expect(loadPersistedFactoryCardOrder()).toBeUndefined();
    expect(loadPersistedFactoryCollapsedCards()).toBeUndefined();
  });
});
