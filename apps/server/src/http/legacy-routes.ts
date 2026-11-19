import { anomalyPath, anomaliesRoute } from "./admin/anomalies.ts";
import { quotaPath, quotasRoute } from "./admin/quotas.ts";
import { healthRoute } from "./instance/health.ts";
import { selftestRoute } from "./instance/selftest.ts";
import { artifactSigningRoute, signingPath } from "./admin/artifact-signing.ts";
import { purgeRoute, purgePath } from "./admin/purge.ts";
import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import {
  Database as DatabaseService,
  schema,
  ProjectRepoLive,
  InstanceSettingsRepoLive,
} from "@repo/db";
import { AuthorizationCeilings } from "@repo/authz";
import { isProjectsPath, projectsRoute } from "./admin/projects.ts";
import { capabilitiesRoute } from "./instance/capabilities.ts";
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
    bucket,
    kv,
    token,
    env,
    authConfig,
    databaseLayer,
    capabilities,
    coordinatorLayer,
    rateLimitLayer,
    auditLayer,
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

  const health = healthRoute(
    {
      d1: Effect.gen(function* () {
        const db = yield* DatabaseService;

        return yield* db.query("health", (db) =>
          db.select({ id: schema.user.id }).from(schema.user).limit(1),
        );
      }).pipe(Effect.provide(databaseLayer)),
      r2: Effect.flatMap(bucket.raw, (raw) => Effect.tryPromise(() => raw.head("__healthz"))),
      kv: Effect.flatMap(kv.raw, (raw) => Effect.tryPromise(() => raw.get("__healthz"))),
      coordinator: Effect.flatMap(CoordinatorClient, (client) =>
        client.cacheGeneration("__healthz", true),
      ).pipe(Effect.provide(coordinatorLayer)),
    },
    {
      analytics: capabilities.analytics.enabled,
      auditHistory: capabilities.auditHistory.enabled,
      directUploads: capabilities.directUploads.enabled,
      emailSending: capabilities.emailSending.enabled,
    },
  ).pipe(Effect.provide(rateLimitLayer));

  const selftest = selftestRoute(bucket).pipe(
    Effect.provide(
      Layer.mergeAll(
        authLayer,
        auditLayer,
        rateLimitLayer,
        authConfig,
        InstanceSettingsRepoLive,
      ).pipe(Layer.provideMerge(databaseLayer)),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { code: "selftest_unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  const report = capabilitiesRoute(
    capabilities,
    env.LEGACY_TOKEN_ENABLED ? token : undefined,
    authLayer,
  ).pipe(
    Effect.provide(rateLimitLayer),
    Effect.catch(() =>
      HttpServerResponse.json(
        { code: "internal_error" },
        { status: 500, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  const router = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");

    if (pathname === "/healthz")
      return request.method === "GET" ? yield* health : HttpServerResponse.empty({ status: 405 });

    if (pathname === "/api/instance/selftest") return yield* selftest;

    if (anomalyPath.test(pathname)) return yield* anomalySettings;

    if (quotaPath.test(pathname)) return yield* quotaSettings;

    if (signingPath.test(pathname)) return yield* signingSettings;

    if (pathname === "/api/instance/capabilities") return yield* report;

    if (purgePath.test(pathname)) return yield* purge;

    if (isProjectsPath(pathname)) return yield* projects;

    return yield* isAuthPath(pathname) ? auth : artifacts;
  });

  return router;
};
