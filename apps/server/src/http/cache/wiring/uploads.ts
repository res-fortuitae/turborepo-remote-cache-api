import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { ArtifactOperation } from "@repo/analytics";
import type { ServerLayers } from "../../../layers/index.ts";
import { uploadChunked } from "../chunked-upload.ts";
import type { ArtifactScope } from "../dependencies.ts";
import * as EdgeCache from "../edge-cache.ts";
import { multipartRoute } from "../multipart.ts";
import { ApiError } from "../responses.ts";
import type { CacheServices } from "./services.ts";
import { invalidateUpload } from "../upload-cleanup.ts";

/** The R2 bucket, able to remove an upload only while it is still the given session's. */
export const makeUploadBucket = ({ bucket }: ServerLayers) => ({
  ...bucket,
  invalidateUpload: (key: string, session: string) =>
    Effect.flatMap(bucket.raw, (raw) => invalidateUpload(raw, key, session)),
});

/** Store a body of unknown length in parts. */
export const makeUploadChunked =
  ({ bucket }: ServerLayers) =>
  (
    key: string,
    body: Stream.Stream<Uint8Array, unknown>,
    options: {
      maxBytes: number;
      customMetadata: Record<string, string>;
      httpMetadata: { contentType: string };
    },
  ) =>
    Effect.flatMap(bucket.raw, (raw) => uploadChunked(raw, key, body, options));

/** The multipart upload protocol, recording completed uploads and dropping stale edge copies. */
export const makeMultipart =
  (
    { edgeCacheEnabled, execution, quotasLayer, multipartLayer }: ServerLayers,
    emitOperation: (
      scope: ArtifactScope,
      operation: ArtifactOperation,
    ) => Effect.Effect<void, never, CacheServices>,
  ) =>
  (
    scope: ArtifactScope,
    recheck: Effect.Effect<
      ArtifactScope,
      ApiError,
      CacheServices | HttpServerRequest.HttpServerRequest
    >,
  ) =>
    multipartRoute(
      scope,
      recheck,
      (scope, operation) => execution.waitUntil(emitOperation(scope, operation)),
      (hash) =>
        EdgeCache.createArtifactCache(edgeCacheEnabled).remove(
          scope.prefix,
          hash,
          scope.cacheGeneration,
        ),
    ).pipe(
      Effect.provide(Layer.mergeAll(multipartLayer, quotasLayer)),
      Effect.mapError((error) =>
        error instanceof ApiError
          ? error
          : new ApiError({
              status: error._tag === "QuotaExceeded" ? 403 : error._tag === "QuotaBusy" ? 429 : 503,
              code:
                error._tag === "QuotaExceeded"
                  ? "over_limit"
                  : error._tag === "QuotaBusy"
                    ? "upload_busy"
                    : "multipart_unavailable",
              retryAfter: error._tag === "QuotaBusy" ? 1 : undefined,
              message: "Multipart upload unavailable",
            }),
      ),
    );
