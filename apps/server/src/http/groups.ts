import { AnalyticsQueryLive } from "@repo/analytics";
import { AuditReaderLive } from "@repo/audit";
import { CoordinatorClient } from "@repo/coordinator";
import {
  Database as DatabaseService,
  InstanceSettingsRepoLive,
  ProjectRepoLive,
  schema,
} from "@repo/db";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type { ServerLayers } from "../layers/index.ts";
import { projectsGroup } from "./admin/projects.ts";
import { projectSettingsGroup } from "./admin/settings.ts";
import { anomaliesRoute } from "./admin/anomalies.ts";
import { artifactSigningRoute } from "./admin/artifact-signing.ts";
import { purgeRoute } from "./admin/purge.ts";
import { quotasRoute } from "./admin/quotas.ts";
import { AuthorizationCeilings } from "@repo/authz";
import { analyticsGroup } from "./analytics/analytics.ts";
import { authRoutes } from "./auth/auth.ts";
import { auditGroup } from "./audit/audit.ts";
import { developerTokensGroup } from "./tokens/developer-tokens.ts";
import { instanceGroup } from "./instance/instance.ts";
import { capabilitiesRoute } from "./instance/capabilities.ts";
import { healthRoute } from "./instance/health.ts";
import { selftestRoute } from "./instance/selftest.ts";
import { jwksRoute, oidcRoutes } from "./tokens/oidc.ts";

/** Each `ServerApi` group, given the domain layers its handlers use. */
export const apiGroups = (layers: ServerLayers) =>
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
    oidcRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer).group,
    developerTokensGroup(layers.developerTokensLayer),
    instanceGroup(instanceHandlers(layers)),
    projectsGroup(Layer.mergeAll(layers.authLayer, layers.projectsLayer)),
    projectSettingsGroup(projectSettingsHandlers(layers)),
  );

/** The instance handlers: health probes, the capability report and the self-test. */
const instanceHandlers = (layers: ServerLayers) => {
  const health = healthRoute(
    {
      d1: Effect.gen(function* () {
        const db = yield* DatabaseService;

        return yield* db.query("health", (db) =>
          db.select({ id: schema.user.id }).from(schema.user).limit(1),
        );
      }).pipe(Effect.provide(layers.databaseLayer)),
      r2: Effect.flatMap(layers.bucket.raw, (raw) =>
        Effect.tryPromise(() => raw.head("__healthz")),
      ),
      kv: Effect.flatMap(layers.kv.raw, (raw) => Effect.tryPromise(() => raw.get("__healthz"))),
      coordinator: Effect.flatMap(CoordinatorClient, (client) =>
        client.cacheGeneration("__healthz", true),
      ).pipe(Effect.provide(layers.coordinatorLayer)),
    },
    {
      analytics: layers.capabilities.analytics.enabled,
      auditHistory: layers.capabilities.auditHistory.enabled,
      directUploads: layers.capabilities.directUploads.enabled,
      emailSending: layers.capabilities.emailSending.enabled,
    },
  ).pipe(Effect.provide(layers.rateLimitLayer));

  const selftest = selftestRoute(layers.bucket).pipe(
    Effect.provide(
      Layer.mergeAll(
        layers.authLayer,
        layers.auditLayer,
        layers.rateLimitLayer,
        layers.authConfig,
        InstanceSettingsRepoLive,
      ).pipe(Layer.provideMerge(layers.databaseLayer)),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { code: "selftest_unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  const report = capabilitiesRoute(
    layers.capabilities,
    layers.env.LEGACY_TOKEN_ENABLED ? layers.token : undefined,
    layers.authLayer,
  ).pipe(
    Effect.provide(layers.rateLimitLayer),
    Effect.catch(() =>
      HttpServerResponse.json(
        { code: "internal_error" },
        { status: 500, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  return { health, capabilities: report, selftest };
};

/** The project settings handlers: quotas, anomalies, artifact signing and purges. */
const projectSettingsHandlers = (layers: ServerLayers) => {
  const anomalySettings = anomaliesRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        layers.anomaliesLayer,
        layers.authLayer,
        layers.authorizationLayer,
        InstanceSettingsRepoLive,
        Layer.succeed(AuthorizationCeilings, layers.env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(layers.databaseLayer),
  );

  const quotaSettings = quotasRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        layers.quotasLayer,
        layers.authLayer,
        layers.authorizationLayer,
        InstanceSettingsRepoLive,
        Layer.succeed(AuthorizationCeilings, layers.env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(layers.databaseLayer),
  );

  const signingSettings = artifactSigningRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        layers.artifactSigningLayer,
        layers.authLayer,
        layers.authorizationLayer,
        layers.databaseLayer,
        InstanceSettingsRepoLive.pipe(Layer.provide(layers.databaseLayer)),
        Layer.succeed(AuthorizationCeilings, layers.env.IDENTITY_CEILINGS),
      ),
    ),
    Effect.provide(layers.databaseLayer),
  );

  const purge = purgeRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        layers.incidentLayer,
        layers.authLayer,
        layers.authorizationLayer,
        ProjectRepoLive,
        InstanceSettingsRepoLive,
      ).pipe(Layer.provideMerge(layers.databaseLayer)),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { message: "Purge unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  return {
    quotas: quotaSettings,
    anomalies: anomalySettings,
    signing: signingSettings,
    purges: purge,
  };
};

/** Effect HTTP routes outside the API contract. */
export const extraRoutes = (layers: ServerLayers) =>
  Layer.mergeAll(
    authRoutes(layers.authLayer),
    jwksRoute(layers.verifierLayer),
    oidcRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer).alias,
  );
