import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArtifactStore, type ArtifactMetadata } from "@repo/artifacts/cache";
import { CanonicalOrigin } from "@repo/deploy-config";
import type { ApiDependencies, ArtifactScope, CacheRequest } from "../dependencies.ts";
import { ApiError, badRequest } from "../responses.ts";

/**
 * `PUT /v8/artifacts/:hash`: store the streamed body, then re-authenticate so
 * a revocation or purge racing the upload cannot leave the artifact behind.
 */
export const uploadEndpoint = <R>({
  bucket,
  uploadChunked,
  withinUploadQuota,
  edgeCacheEnabled,
  cache,
  maxUploadBytes = 100_000_000,
  recordUploadCleanup = () => Effect.void,
}: ApiDependencies<R>) => {
  const upload = Effect.fn("Api.upload")(function* (
    team: string,
    hash: string,
    uploadLimit: number,
    recheck: Effect.Effect<ArtifactScope, ApiError, R | HttpServerRequest.HttpServerRequest>,
    generation = 0,
    provenance: Record<string, string> = {},
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const h = request.headers;
    const contentLength =
      h["content-length"] === undefined ? undefined : Number(h["content-length"]);

    if (
      (contentLength === undefined && !uploadChunked) ||
      (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0))
    ) {
      return yield* badRequest("Missing or invalid Content-Length header");
    }

    if (contentLength !== undefined && contentLength > uploadLimit)
      return yield* new ApiError({
        status: 413,
        code: "payload_too_large",
        message: `Artifact exceeds direct upload limit (${uploadLimit} bytes); use tcache exec`,
      });

    const duration = h["x-artifact-duration"];

    if (duration !== undefined && !/^\d+$/.test(duration)) {
      return yield* badRequest("Invalid x-artifact-duration header");
    }

    const meta: ArtifactMetadata = { ...provenance, uploadSession: crypto.randomUUID() };

    if (duration) meta.duration = duration;

    if (h["x-artifact-tag"]) meta.tag = h["x-artifact-tag"];

    if (h["x-artifact-sha"]) meta.sha = h["x-artifact-sha"];

    if (h["x-artifact-dirty-hash"]) meta.dirtyHash = h["x-artifact-dirty-hash"];

    if (new TextEncoder().encode(JSON.stringify(meta)).byteLength > 6000)
      return yield* badRequest("Artifact metadata is too large");

    const store = yield* ArtifactStore;
    const options = {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { ...meta },
    };
    if (contentLength === undefined)
      yield* uploadChunked!(`${team}/${hash}`, request.stream, {
        ...options,
        maxBytes: uploadLimit,
      });
    else yield* store.put(team, hash, request.stream, { ...options, contentLength });

    // A deletion or archive racing an upload must not leave a newly written artifact.
    yield* recheck.pipe(
      Effect.flatMap((current) =>
        (current.cacheGeneration ?? 0) === generation
          ? Effect.void
          : Effect.fail(
              new ApiError({
                status: 409,
                code: "purge_race",
                message: "Project cache was purged during upload; retry",
              }),
            ),
      ),
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (error.status >= 500)
            return yield* new ApiError({
              status: 503,
              code: "authorization_unavailable",
              message: "Upload authorization recheck unavailable; retry",
            });
          if (bucket.invalidateUpload) {
            const removed = yield* bucket
              .invalidateUpload(`${team}/${hash}`, meta.uploadSession!)
              .pipe(
                Effect.mapError(
                  () =>
                    new ApiError({
                      status: 503,
                      code: "cleanup_unavailable",
                      message: "Upload cleanup unavailable",
                    }),
                ),
              );
            if (removed) yield* recordUploadCleanup(team, hash);
          }
          return yield* Effect.fail(
            error.status === 401
              ? new ApiError({
                  status: 403,
                  code: "upload_revoked",
                  message: "Upload authorization revoked",
                })
              : error,
          );
        }),
      ),
    );

    // Drop any stale copy cached in this datacenter.
    if (edgeCacheEnabled) yield* cache.remove(team, hash, generation);
    const origin = yield* CanonicalOrigin;

    return yield* HttpServerResponse.json(
      { urls: [`${origin}/v8/artifacts/${hash}`] },
      { status: 202 },
    );
  });

  return ({ request, team, segment, scope, provenance, recheck }: CacheRequest<R>) =>
    Effect.gen(function* () {
      const length = request.headers["content-length"];
      const size = length === undefined ? undefined : Number(length);
      if (
        (size === undefined && !uploadChunked) ||
        (size !== undefined && (!/^\d+$/.test(length!) || !Number.isSafeInteger(size) || size < 0))
      )
        return yield* badRequest("Missing or invalid Content-Length header");
      const limit = Math.min(scope.maxUploadBytes, maxUploadBytes);
      if (size !== undefined && size > limit)
        return yield* new ApiError({
          status: 413,
          code: "payload_too_large",
          message: `Artifact exceeds direct upload limit (${limit} bytes); use tcache exec`,
        });
      const uploading = upload(
        team,
        segment!,
        Math.min(scope.maxUploadBytes, maxUploadBytes),
        recheck,
        scope.cacheGeneration,
        provenance,
      ).pipe(
        Effect.provideService(ArtifactStore, yield* ArtifactStore),
        Effect.provideService(CanonicalOrigin, yield* CanonicalOrigin),
        Effect.mapError((error) =>
          error instanceof ApiError
            ? error
            : new ApiError({ status: 500, code: "internal_error", message: "Storage error" }),
        ),
      );
      return yield* withinUploadQuota
        ? withinUploadQuota(
            scope,
            segment!,
            request.headers["content-length"] === undefined
              ? undefined
              : Number(request.headers["content-length"]),
            uploading,
          )
        : uploading;
    });
};
