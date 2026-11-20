import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { ApiDependencies } from "./dependencies.ts";
import { makeCacheApi } from "./routes.ts";

/**
 * Turborepo Remote Cache API (https://turborepo.dev/api/remote-cache-spec).
 *
 *   GET  /v8/artifacts/status        caching status
 *   POST /v8/artifacts               query artifact metadata
 *   POST /v8/artifacts/events        record cache usage events
 *   HEAD /v8/artifacts/:hash         artifact exists
 *   GET  /v8/artifacts/:hash         download artifact
 *   PUT  /v8/artifacts/:hash         upload artifact
 *        /v8/x/uploads/...           multipart uploads
 *
 * The Worker registers `makeCacheApi`'s routes on its own router. This serves
 * one request through those routes on a router of their own, for the
 * instance self-test and for tests that drive the API with an in-memory bucket.
 */
export const artifactApi = <R>(deps: ApiDependencies<R>) => {
  const { routes, fallback } = makeCacheApi(deps);
  const app = Layer.mergeAll(routes, HttpRouter.add("*", "/*", fallback)).pipe(
    Layer.provide(Layer.succeed(HttpRouter.RouterConfig, { ignoreTrailingSlash: true })),
  );
  let handler: Effect.Success<ReturnType<typeof build>> | undefined;
  // The router lives as long as the returned handler, like the Worker's for its isolate.
  // A fresh memo map keeps it apart from the router serving the self-test's own request,
  // whose context would otherwise hand back that router to register these routes on.
  const build = () =>
    Effect.flatMap(Scope.make(), (scope) =>
      HttpRouter.toHttpEffect(app).pipe(
        Scope.provide(scope),
        Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe()),
      ),
    );

  const serve = Effect.suspend(() =>
    handler ? Effect.succeed(handler) : Effect.map(build(), (built) => (handler = built)),
  ).pipe(
    Effect.flatMap((handle) => Effect.scoped(handle)),
    // Every request matches the catch-all, so the router never reports a missing route.
    Effect.catchTag("HttpServerError", (error) => Effect.die(error)),
  );

  // The router's request markers erase the routes' types; every route answers like `fallback`.
  return serve as unknown as typeof fallback;
};

export { makeCacheApi } from "./routes.ts";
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
