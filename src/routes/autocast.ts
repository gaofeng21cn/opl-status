/**
 * AutoCast Status Route Facade (`src/routes/autocast.ts`).
 * Modularized into `src/routes/autocast/{constants,v3-projection,storage,deadman}.ts`.
 * V3 projection (`v3-projection.ts`) has zero dependency on `autocast-legacy-v2.ts`.
 */
export { AUTOCAST_FENCE_LAG_DEADMAN_MINUTES } from "./autocast/constants.ts";
export { normalizeV3SnapshotToLiveFloor } from "./autocast/v3-projection.ts";
export {
  buildAutoCastView,
  clearAutoCastNavSummary,
  handleGetAutoCastLiveFloor,
  handleIngestAutoCastLiveFloor,
  handleIngestAutoCastProduction,
  handleIngestAutoCastPublish,
  ingestRawAutoCastLiveFloorSnapshot,
  persistAutoCastLiveFloorSnapshot,
  persistAutoCastProductionSnapshot,
  persistAutoCastPublishSnapshot,
  readAutoCastNavSummary,
} from "./autocast/storage.ts";
export { evaluateAutoCastDeadman, handleTestAutoCastAlert } from "./autocast/deadman.ts";
