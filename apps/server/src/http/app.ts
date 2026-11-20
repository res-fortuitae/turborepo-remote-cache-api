import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { ServerLayers } from "../layers/index.ts";
import { allowedMethods, apiRoutes, ServerApi } from "./api.ts";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { apiGroups, extraRoutes } from "./groups.ts";
import { cacheRoutes } from "./cache/artifacts.ts";
import { ExchangeApi, exchangeRoutes } from "./tokens/oidc.ts";
import { withSecurityHeaders } from "./middleware/security-headers.ts";

/** Path matching keeps the optional trailing slash every route has accepted. */
const RouterConfig = Layer.succeed(HttpRouter.RouterConfig, { ignoreTrailingSlash: true });

/**
 * Answer a contract path requested with an unsupported method with 405, and
 * hand every other request to `last`: the Turborepo cache API's catch-all,
 * which answers Turbo's identity probes, CORS preflights and the cache
 * requests its own routes pass on, and 404s the rest.
 */
const fallback = <E, R>(
  apis: ReadonlyArray<(pathname: string) => ReadonlyArray<string>>,
  last: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => {
  const allowed = (pathname: string) => [...new Set(apis.flatMap((api) => api(pathname)))];

  return HttpRouter.add(
    "*",
    "/*",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const methods = allowed(new URL(request.url, "http://localhost").pathname);

      if (methods.length === 0) return yield* last;

      return yield* HttpServerResponse.json(
        { code: "method_not_allowed", message: "Method not allowed" },
        { status: 405, headers: { allow: methods.join(", "), "cache-control": "no-store" } },
      );
    }),
  );
};

/**
 * Build the Worker's HTTP handler once per isolate.
 *
 * Routes are registered on an Effect `HttpRouter`. The returned effect handles
 * one request: it needs the request and Alchemy's per-request runtime context,
 * both of which Alchemy provides to `fetch`.
 */
export const makeHttpApp = (layers: ServerLayers) => {
  const cache = cacheRoutes(layers);

  return serveRoutes(
    Layer.mergeAll(
      apiApp(ServerApi, apiGroups(layers), cache.fallback, {
        api: ExchangeApi,
        routes: exchangeRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer),
      }),
      cache.routes,
      extraRoutes(layers),
    ),
  ).pipe(Effect.map(Effect.provide(layers.originLayer)));
};

/**
 * An API's routes and any contract routes served outside it, then the 405
 * rule for all of them, then `last` for every other request.
 */
export const apiApp = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
  E,
  R,
  LE,
  LR,
  XId extends string = never,
  XGroups extends HttpApiGroup.Constraint = never,
  XE = never,
  XR = never,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  groups: Layer.Layer<HttpApiGroup.ToService<Id, Groups>, E, R>,
  last: Effect.Effect<HttpServerResponse.HttpServerResponse, LE, LR>,
  extra?: {
    readonly api: HttpApi.HttpApi<XId, XGroups>;
    readonly routes: Layer.Layer<never, XE, XR>;
  },
) =>
  Layer.mergeAll(
    apiRoutes(api, groups),
    extra?.routes ?? Layer.empty,
    fallback(
      extra ? [allowedMethods(api), allowedMethods(extra.api)] : [allowedMethods(api)],
      last,
    ),
  );

/** Register routes on a router that lives for the isolate, behind the security headers. */
export const serveRoutes = <E, R>(routes: Layer.Layer<never, E, R>) =>
  Effect.gen(function* () {
    // Alchemy never closes the constructor's scope, so the router lives for the isolate.
    const isolate = yield* Scope.make();
    const handle = yield* HttpRouter.toHttpEffect(routes.pipe(Layer.provide(RouterConfig))).pipe(
      Scope.provide(isolate),
    );

    return withSecurityHeaders(handle);
  });
