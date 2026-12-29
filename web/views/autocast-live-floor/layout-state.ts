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


export const CJK_RE = /[\u4e00-\u9fff]/;
export const DEFAULT_FINISHED_LIMIT = 6;
export const FACTORY_ORDER_STORAGE_KEY = "opl-autocast-factory-order-v3";
export const FACTORY_COLLAPSED_STORAGE_KEY = "opl-autocast-factory-collapsed-v3";
const LEGACY_FACTORY_STORAGE_KEYS = [
  "opl-autocast-factory-order-v1",
  "opl-autocast-factory-collapsed-v1",
  "opl-autocast-factory-order-v2",
  "opl-autocast-factory-collapsed-v2",
] as const;
export const DEFAULT_FACTORY_CARD_ORDER = [
  "alerts",
  "workloads",
  "v3_plane",
  "conveyor",
  "running",
  "nodes",
  "finished",
  "quarantine_repair",
  "pending_queue",
  "premiere_schedule",
  "inplace_schedule",
  "pools",
  "preprod",
  "sub_engines",
] as const;
export const DEFAULT_FACTORY_COLLAPSED_CARDS = [
  "alerts",
  "quarantine_repair",
  "pending_queue",
  "premiere_schedule",
  "inplace_schedule",
  "pools",
  "preprod",
  "sub_engines",
] as const;

export type FactoryCardId = (typeof DEFAULT_FACTORY_CARD_ORDER)[number];

export interface FactoryDeckCardItem {
  id: FactoryCardId;
  title: string;
  summary: string;
  bodyHtml: string;
  infoHtml?: string;
  forceExpanded?: boolean;
}

export function resolveOrderedFactoryCardIds(customOrder?: string[]): FactoryCardId[] {
  const valid = new Set<string>(DEFAULT_FACTORY_CARD_ORDER);
  const out: FactoryCardId[] = [];
  const seen = new Set<string>();
  if (Array.isArray(customOrder)) {
    for (const raw of customOrder) {
      if (valid.has(raw) && !seen.has(raw)) {
        out.push(raw as FactoryCardId);
        seen.add(raw);
      }
    }
  }
  for (const id of DEFAULT_FACTORY_CARD_ORDER) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

export function resolveCollapsedCardSet(state: AutoCastPageState): Set<string> {
  if (Array.isArray(state.factoryCollapsedCards)) {
    return new Set(state.factoryCollapsedCards);
  }
  const defaults = new Set<string>(DEFAULT_FACTORY_COLLAPSED_CARDS);
  if (state.livePoolsExpanded === true) {
    defaults.delete("pools");
  }
  return defaults;
}


export function loadPersistedFactoryCardOrder(): string[] | undefined {
  try {
    if (typeof localStorage === "undefined") return undefined;
    const raw = localStorage.getItem(FACTORY_ORDER_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const ids = parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
    return ids.length > 0 ? ids : undefined;
  } catch {
    return undefined;
  }
}

export function loadPersistedFactoryCollapsedCards(): string[] | undefined {
  try {
    if (typeof localStorage === "undefined") return undefined;
    const raw = localStorage.getItem(FACTORY_COLLAPSED_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === "string")) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function clearPersistedFactoryLayout(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(FACTORY_ORDER_STORAGE_KEY);
    localStorage.removeItem(FACTORY_COLLAPSED_STORAGE_KEY);
    for (const key of LEGACY_FACTORY_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

export function persistFactoryLayout(state: AutoCastPageState): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Array.isArray(state.factoryCardOrder)) {
      localStorage.setItem(FACTORY_ORDER_STORAGE_KEY, JSON.stringify(state.factoryCardOrder));
    }
    if (Array.isArray(state.factoryCollapsedCards)) {
      localStorage.setItem(FACTORY_COLLAPSED_STORAGE_KEY, JSON.stringify(state.factoryCollapsedCards));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function announceDeckUpdate(root: HTMLElement, message: string): void {
  const region = root.querySelector<HTMLElement>("#ac-lf-live-region");
  if (!region) return;
  region.textContent = "";
  requestAnimationFrame(() => {
    region.textContent = message;
  });
}

export const INFO_ICON_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.35"/><path d="M8 7.2v4.1"/><circle cx="8" cy="4.75" r="0.6" fill="currentColor" stroke="none"/></svg>`;

export function infoTipHtml(title: string, lines: Array<string | null | undefined>): string {
  const cleanLines = lines.map((x) => (x || "").trim()).filter(Boolean);
  if (cleanLines.length === 0) return "";
  const body = cleanLines.join("\n");
  return `<span class="ac-info-btn" role="button" tabindex="0" aria-label="${esc(title || tr("查看说明", "Details"))}" data-tip-title="${esc(title)}" data-tip-body="${esc(body)}">${INFO_ICON_SVG}</span>`;
}


