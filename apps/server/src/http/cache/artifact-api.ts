import { makeEndpoints } from "./endpoints/index.ts";
import type { ApiDependencies } from "./dependencies.ts";
import { makeFallback } from "./fallback.ts";
import { makePipeline } from "./pipeline.ts";

/**
 * Turborepo Remote Cache API (https://turborepo.dev/api/remote-cache-spec).
 *
 *   GET  /v8/artifacts/status        caching status
 *   POST /v8/artifacts               query artifact metadata
 *   POST /v8/artifacts/events        record cache usage events
 *   HEAD /v8/artifacts/:hash         artifact exists
 *   GET  /v8/artifacts/:hash         download artifact
 *   PUT  /v8/artifacts/:hash         upload artifact
 *
 * The handler is independent of the Worker runtime so unit tests can drive it
 * with an in-memory bucket; `worker.ts` supplies the R2 binding.
 */
export const artifactApi = <R>(deps: ApiDependencies<R>) =>
  makeFallback(makePipeline(deps), makeEndpoints(deps));

export { ApiError } from "./responses.ts";
export { legacyTeamScope, safeEqual } from "./authentication.ts";
export type {
  ApiDependencies,
  ArtifactBucket,
  ArtifactPutOptions,
  ArtifactScope,
  StoredArtifact,
  StoredArtifactBody,
} from "./dependencies.ts";
