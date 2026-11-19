import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { authRoute, isAuthPath } from "./auth/auth.ts";
import { makeArtifactRoutes } from "./cache/artifacts.ts";
import type { ServerLayers } from "../layers/index.ts";

/** Requests not yet served by an HttpApi group, routed by path. */
export const makeLegacyRoutes = (layers: ServerLayers) => {
  const artifacts = makeArtifactRoutes(layers);

  const { authLayer } = layers;

  const auth = authRoute(authLayer);

  const router = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");

    return yield* isAuthPath(pathname) ? auth : artifacts;
  });

  return router;
};
