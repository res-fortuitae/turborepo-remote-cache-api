import { AnalyticsQueryLive } from "@repo/analytics";
import { AuditReaderLive } from "@repo/audit";
import { ProjectRepoLive } from "@repo/db";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { ServerLayers } from "../layers/index.ts";
import { allowedMethods, apiRoutes, ServerApi } from "./api.ts";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { analyticsGroup } from "./analytics/analytics.ts";
import { auditGroup } from "./audit/audit.ts";
import { makeLegacyRoutes } from "./legacy-routes.ts";
import { withSecurityHeaders } from "./middleware/security-headers.ts";

/** Path matching keeps the optional trailing slash every route has accepted. */
const RouterConfig = Layer.succeed(HttpRouter.RouterConfig, { ignoreTrailingSlash: true });

/** Each API group with the domain layers its handlers use. */
const apiGroups = (layers: ServerLayers) =>
  Layer.mergeAll(
    auditGroup(
      Layer.mergeAll(
        layers.authLayer,
        layers.authorizationLayer,
        layers.auditLayer,
        AuditReaderLive.pipe(Layer.provide(layers.historyLayer)),
      ).pipe(Layer.provide(layers.databaseLayer)),
    ),
    analyticsGroup(
      Layer.mergeAll(
        layers.authLayer,
        layers.authorizationLayer,
        ProjectRepoLive,
        AnalyticsQueryLive,
        layers.drilldownLayer,
      ).pipe(Layer.provide(layers.databaseLayer)),
    ),
  );

/**
 * Answer a contract path requested with an unsupported method with 405, and
 * hand every other unmatched request to the legacy path dispatch.
 */
const fallback = <Id extends string, Groups extends HttpApiGroup.Constraint, E, R>(
  api: HttpApi.HttpApi<Id, Groups>,
  legacy: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => {
  const allowed = allowedMethods(api);

  return HttpRouter.add(
    "*",
    "/*",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const methods = allowed(new URL(request.url, "http://localhost").pathname);

      if (methods.length === 0) return yield* legacy;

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
export const makeHttpApp = (layers: ServerLayers) =>
  serveRoutes(apiApp(ServerApi, apiGroups(layers), makeLegacyRoutes(layers))).pipe(
    Effect.map(Effect.provide(layers.originLayer)),
  );

/** An API's routes, then the 405 rule, then `legacy` for every other request. */
export const apiApp = <Id extends string, Groups extends HttpApiGroup.Constraint, E, R, LE, LR>(
  api: HttpApi.HttpApi<Id, Groups>,
  groups: Layer.Layer<HttpApiGroup.ToService<Id, Groups>, E, R>,
  legacy: Effect.Effect<HttpServerResponse.HttpServerResponse, LE, LR>,
) => Layer.mergeAll(apiRoutes(api, groups), fallback(api, legacy));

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
