import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { HttpBodyError } from "effect/http/HttpBody";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { uploadProvenance, type ArtifactStorageError } from "@repo/artifacts/cache";
import { API_KEY_WARNING } from "@repo/auth/api-key-warning";
import { makeAuthenticate } from "./authentication.ts";
import type { ApiDependencies, Endpoint } from "./dependencies.ts";
import { artifactOperation, recordsOperation } from "./operation.ts";
import type { CachePath } from "./paths.ts";
import { ApiError, errorResponse } from "./responses.ts";
import { makeStoreLayer } from "./store.ts";

/**
 * The steps every cache API request runs through around its endpoint handler.
 *
 * `authenticated` runs, in order: the pre-authentication rate limit, the
 * credential check, the scope's rate limit, then the handler, and records the
 * artifact operation. `respond` wraps a whole request: it maps storage errors
 * to 500, audits 401 denials, answers errors as JSON and marks every response
 * `no-store`.
 */
export const makePipeline = <R>(deps: ApiDependencies<R>) => {
  const {
    bucket,
    waitUntil,
    emitArtifactOp = () => Effect.void,
    auditDenial = () => Effect.void,
    guard = () => Effect.void,
    guardAuthentication = Effect.void,
  } = deps;
  const storeLayer = makeStoreLayer(bucket);
  const authenticate = makeAuthenticate(deps);

  const authenticated = (path: CachePath, endpoint: Endpoint<R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      yield* guardAuthentication;

      const validityAt = yield* Clock.currentTimeMillis;
      const scope = yield* authenticate();
      const provenance = uploadProvenance(scope.credential);
      const method = request.method;

      const startedAt = Date.now();
      const response = yield* Effect.gen(function* () {
        yield* guard(scope);
        return yield* endpoint({
          request,
          method,
          scope,
          team: scope.prefix,
          segment: path.segment,
          provenance,
          recheck: authenticate(true, validityAt),
        });
      }).pipe(Effect.catchTags({ ApiError: errorResponse }));

      if (recordsOperation(path, method))
        yield* waitUntil(
          emitArtifactOp(scope, artifactOperation(request, response, path, startedAt, provenance)),
        );

      return scope.credential?.credentialType === "apiKey"
        ? HttpServerResponse.setHeader(response, "warning", API_KEY_WARNING)
        : response;
    });

  const respond = <R2>(
    effect: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      ApiError | ArtifactStorageError | HttpBodyError,
      R2
    >,
  ) =>
    effect.pipe(
      Effect.provide(storeLayer),
      Effect.catchTags({
        ArtifactStorageError: (error) =>
          Effect.logError("R2 error", error).pipe(
            Effect.andThen(
              Effect.fail(
                new ApiError({
                  status: 500,
                  code: "internal_error",
                  message: "Storage error",
                }),
              ),
            ),
          ),
      }),
      Effect.catchTags({
        ApiError: (error) =>
          Effect.gen(function* () {
            if (error.status === 401) {
              yield* auditDenial(error).pipe(
                Effect.mapError(
                  () =>
                    new ApiError({
                      status: 500,
                      code: "unavailable",
                      message: "Cache audit unavailable",
                    }),
                ),
              );
            }

            return yield* errorResponse(error);
          }).pipe(Effect.catchTags({ ApiError: errorResponse })),
      }),
      // Only the tenant/generation-keyed Workers cache may retain artifact bytes.
      // Public URLs do not encode credential scope, so downstream caches must not reuse them.
      Effect.map((response) => HttpServerResponse.setHeader(response, "cache-control", "no-store")),
    );

  return { authenticated, respond };
};
