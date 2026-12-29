/**
 * AutoCast Live Floor View Facade (`web/views/autocast-live-floor.ts`).
 * Modularized into `web/views/autocast-live-floor/*` (matching `web/home-infra/` pattern).
 */
export {
  DEFAULT_FACTORY_CARD_ORDER,
  DEFAULT_FACTORY_COLLAPSED_CARDS,
  FACTORY_COLLAPSED_STORAGE_KEY,
  FACTORY_ORDER_STORAGE_KEY,
  clearPersistedFactoryLayout,
  loadPersistedFactoryCardOrder,
  loadPersistedFactoryCollapsedCards,
} from "./autocast-live-floor/layout-state.ts";
export {
  formatStructuredAlertDetail,
  isMachineDiagnosticString,
  type StructuredAlertBackendContext,
  type StructuredAlertDetail,
} from "./autocast-live-floor/alerts-format.ts";
export { formatAgoSec, formatCountdownUntil, formatStopwatchSec } from "./autocast-live-floor/format-helpers.ts";
export { buildAutoCastLiveFloorHtml } from "./autocast-live-floor/floor-sections.ts";
export { bindAutoCastLiveFloorEvents } from "./autocast-live-floor/events.ts";
