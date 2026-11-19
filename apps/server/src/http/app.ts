import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { ServerLayers } from "../layers/index.ts";
import { makeLegacyRoutes } from "./legacy-routes.ts";
import { withSecurityHeaders } from "./middleware/security-headers.ts";

/** Path matching keeps the optional trailing slash every route has accepted. */
const RouterConfig = Layer.succeed(HttpRouter.RouterConfig, { ignoreTrailingSlash: true });

/**
 * Build the Worker's HTTP handler once per isolate.
 *
 * Routes are registered on an Effect `HttpRouter`. The returned effect handles
 * one request: it needs the request and Alchemy's per-request runtime context,
 * both of which Alchemy provides to `fetch`.
 */
export const makeHttpApp = (layers: ServerLayers) =>
  serveRoutes(Layer.mergeAll(HttpRouter.add("*", "/*", makeLegacyRoutes(layers)))).pipe(
    Effect.map(Effect.provide(layers.originLayer)),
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
