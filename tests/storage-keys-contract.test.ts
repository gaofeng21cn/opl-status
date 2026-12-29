import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTOCAST_LIVE_ALERTS_STORAGE_KEY,
  CLOUD_TOPO_COLLAPSED_STORAGE_KEY,
  COMPUTE_FOLD_OPEN_STORAGE_KEY,
  HOME_TAB_ORDER_STORAGE_KEY,
  loadAutoCastLiveAlertsEnabled,
  loadCloudTopoCollapsed,
  loadComputeFoldOpen,
  loadHomeTabOrder,
  persistAutoCastLiveAlertsEnabled,
  persistCloudTopoCollapsed,
  persistComputeFoldOpen,
  persistHomeTabOrder,
} from "../web/shared/ui-storage.ts";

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

const ALLOWED_STORAGE_OWNERS = new Set([
  "web/shared/ui-storage.ts",
  "web/shared/local-review-console.ts",
  "web/views/autocast-live-floor/layout-state.ts",
]);

function walkTsFiles(dir: string, root: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(root, abs).replaceAll(path.sep, "/");
    if (ent.isDirectory()) {
      if (rel === "web/brand-kit") continue;
      walkTsFiles(abs, root, out);
    } else if (ent.isFile() && ent.name.endsWith(".ts")) {
      out.push(rel);
    }
  }
  return out;
}

describe("opl-status storage keys single-source contract", () => {
  it("forbids raw literal localStorage/sessionStorage key calls outside dedicated storage modules", () => {
    const repoRoot = process.cwd();
    const files = walkTsFiles(path.join(repoRoot, "web"), repoRoot);
    const rawKeyCallRe = /(?:localStorage|sessionStorage)\s*\.\s*(?:getItem|setItem|removeItem)\s*\(\s*["'`][^"'`]+["'`]/g;
    const violations: string[] = [];
    for (const rel of files) {
      if (ALLOWED_STORAGE_OWNERS.has(rel)) continue;
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      const matches = src.match(rawKeyCallRe);
      if (matches) {
        violations.push(`${rel}: ${matches.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("round-trips all shared UI storage preferences consistently", () => {
    const mem = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = mem;

    expect(loadCloudTopoCollapsed()).toBe(false);
    persistCloudTopoCollapsed(true);
    expect(mem.getItem(CLOUD_TOPO_COLLAPSED_STORAGE_KEY)).toBe("1");
    expect(loadCloudTopoCollapsed()).toBe(true);
    persistCloudTopoCollapsed(false);
    expect(loadCloudTopoCollapsed()).toBe(false);

    expect(loadHomeTabOrder()).toEqual([]);
    persistHomeTabOrder(["multi-site", "home"]);
    expect(mem.getItem(HOME_TAB_ORDER_STORAGE_KEY)).toBe(JSON.stringify(["multi-site", "home"]));
    expect(loadHomeTabOrder()).toEqual(["multi-site", "home"]);
    persistHomeTabOrder([]);
    expect(mem.getItem(HOME_TAB_ORDER_STORAGE_KEY)).toBeNull();
    expect(loadHomeTabOrder()).toEqual([]);

    expect(loadComputeFoldOpen()).toBeUndefined();
    persistComputeFoldOpen(true);
    expect(mem.getItem(COMPUTE_FOLD_OPEN_STORAGE_KEY)).toBe("1");
    expect(loadComputeFoldOpen()).toBe(true);
    persistComputeFoldOpen(false);
    expect(mem.getItem(COMPUTE_FOLD_OPEN_STORAGE_KEY)).toBe("0");
    expect(loadComputeFoldOpen()).toBe(false);

    expect(loadAutoCastLiveAlertsEnabled()).toBe(false);
    persistAutoCastLiveAlertsEnabled(true);
    expect(mem.getItem(AUTOCAST_LIVE_ALERTS_STORAGE_KEY)).toBe("1");
    expect(loadAutoCastLiveAlertsEnabled()).toBe(true);
  });
});
