import { anomalyPath, anomaliesRoute } from "./admin/anomalies.ts";
import { quotaPath, quotasRoute } from "./admin/quotas.ts";
import { artifactSigningRoute, signingPath } from "./admin/artifact-signing.ts";
import { purgeRoute, purgePath } from "./admin/purge.ts";
import * as Effect from "effect/Effect";
import { ProjectRepoLive, InstanceSettingsRepoLive } from "@repo/db";
import { AuthorizationCeilings } from "@repo/authz";
import { isProjectsPath, projectsRoute } from "./admin/projects.ts";
import * as Layer from "effect/Layer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { authRoute, isAuthPath } from "./auth/auth.ts";
import { makeArtifactRoutes } from "./cache/artifacts.ts";
import type { ServerLayers } from "../layers/index.ts";

/** Requests not yet served by an HttpApi group, routed by path. */
export const makeLegacyRoutes = (layers: ServerLayers) => {
  const artifacts = makeArtifactRoutes(layers);

  const {
    env,
    databaseLayer,
    authorizationLayer,
    authLayer,
    artifactSigningLayer,
    anomaliesLayer,
    quotasLayer,
    incidentLayer,
    projectsLayer,
  } = layers;

  const anomalySettings = anomaliesRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        anomaliesLayer,
        authLayer,
        authorizationLayer,
        InstanceSettingsRepoLive,
        Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(databaseLayer),
  );

  const quotaSettings = quotasRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        quotasLayer,
        authLayer,
        authorizationLayer,
        InstanceSettingsRepoLive,
        Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(databaseLayer),
  );

  const purge = purgeRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        incidentLayer,
        authLayer,
        authorizationLayer,
        ProjectRepoLive,
        InstanceSettingsRepoLive,
      ).pipe(Layer.provideMerge(databaseLayer)),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { message: "Purge unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  const auth = authRoute(authLayer);

  const projects = projectsRoute(Layer.mergeAll(authLayer, projectsLayer));

  const signingSettings = artifactSigningRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        artifactSigningLayer,
        authLayer,
        authorizationLayer,
        databaseLayer,
        InstanceSettingsRepoLive.pipe(Layer.provide(databaseLayer)),
        Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(databaseLayer),
  );

  const router = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");

    if (anomalyPath.test(pathname)) return yield* anomalySettings;

    if (quotaPath.test(pathname)) return yield* quotaSettings;

    if (signingPath.test(pathname)) return yield* signingSettings;

    if (purgePath.test(pathname)) return yield* purge;

    if (isProjectsPath(pathname)) return yield* projects;

    return yield* isAuthPath(pathname) ? auth : artifacts;
  });

  return router;
};
