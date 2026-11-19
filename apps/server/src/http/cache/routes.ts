import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { ApiDependencies, Endpoint } from "./dependencies.ts";
import { makeEndpoints } from "./endpoints/index.ts";
import { makeFallback } from "./fallback.ts";
import { cachePath } from "./paths.ts";
import { makePipeline } from "./pipeline.ts";

/**
 * The Turborepo cache API as `HttpRouter` routes, plus `fallback`, the
 * catch-all that must be registered last.
 *
 * The router matches paths case-insensitively, decodes them, folds duplicate
 * slashes and skips over parameters longer than 100 characters, while Turbo
 * clients rely on the exact raw paths the cache API has always matched. Each
 * route therefore serves its endpoint only when the raw path and method
 * resolve to that endpoint, and hands any other request to `fallback`, which
 * answers it exactly as before: identity probes, 404s, CORS preflights, and
 * the 400 and 405 answers for cache paths.
 */
export const makeCacheApi = <R>(deps: ApiDependencies<R>) => {
  const pipeline = makePipeline(deps);
  const endpoints = makeEndpoints(deps);
  const fallback = makeFallback(pipeline, endpoints);

  const serve = (endpoint: Endpoint<R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = cachePath(new URL(request.url, "http://localhost").pathname);

      return path !== undefined && endpoints.resolve(path, request.method) === endpoint
        ? yield* pipeline.respond(pipeline.authenticated(path, endpoint))
        : yield* fallback;
    });

  const routes = HttpRouter.addAll([
    HttpRouter.route("GET", "/v8/artifacts/status", serve(endpoints.status)),
    HttpRouter.route("POST", "/v8/artifacts", serve(endpoints.query)),
    HttpRouter.route("POST", "/v8/artifacts/events", serve(endpoints.events)),
    HttpRouter.route("HEAD", "/v8/artifacts/:hash", serve(endpoints.head)),
    HttpRouter.route("GET", "/v8/artifacts/:hash", serve(endpoints.download)),
    HttpRouter.route("PUT", "/v8/artifacts/:hash", serve(endpoints.upload)),
    HttpRouter.route("POST", "/v8/x/uploads", serve(endpoints.multipart)),
    HttpRouter.route("PUT", "/v8/x/uploads/:id/parts/:part", serve(endpoints.multipart)),
    HttpRouter.route("POST", "/v8/x/uploads/:id/complete", serve(endpoints.multipart)),
    HttpRouter.route("POST", "/v8/x/uploads/:id/abort", serve(endpoints.multipart)),
  ]);

  return { routes, fallback };
};
