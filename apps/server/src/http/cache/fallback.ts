import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { makeEndpoints } from "./endpoints/index.ts";
import { cachePath } from "./paths.ts";
import type { makePipeline } from "./pipeline.ts";
import { ApiError } from "./responses.ts";
import {
  isTurboIdentityPath,
  TURBO_COMPATIBILITY_DOCS,
  TURBO_PREFLIGHT_HEADERS,
} from "./turbo-compatibility.ts";

/**
 * Answer any request: Turbo's identity probes with a pointer to the docs,
 * paths outside the cache API with 404, CORS preflights for cache paths, and
 * everything else through the endpoint `resolve` picks.
 */
export const makeFallback = <R>(
  { authenticated, respond }: ReturnType<typeof makePipeline<R>>,
  { resolve }: ReturnType<typeof makeEndpoints<R>>,
) =>
  respond(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://localhost");

      if (isTurboIdentityPath(url.pathname))
        return yield* HttpServerResponse.json(
          {
            code: "unsupported_turbo_identity",
            message: `This cache uses tcache login / tcache link. See ${TURBO_COMPATIBILITY_DOCS}`,
            docs: TURBO_COMPATIBILITY_DOCS,
          },
          { status: 404, headers: { "cache-control": "no-store" } },
        );

      const path = cachePath(url.pathname);
      if (path === undefined) {
        return yield* new ApiError({
          status: 404,
          code: "not_found",
          message: "Not found",
        });
      }

      // Preflight reveals no cache data and does not require a browser to send credentials.
      // Every subsequent operation still authenticates and runs the normal guards.
      if (request.method === "OPTIONS")
        return HttpServerResponse.empty({ status: 204, headers: TURBO_PREFLIGHT_HEADERS });

      return yield* authenticated(path, resolve(path, request.method));
    }),
  );
