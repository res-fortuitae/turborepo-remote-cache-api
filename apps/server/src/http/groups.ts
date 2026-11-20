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
    projectSettingsGroup(projectSettingsLayers(layers)),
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

/** Each project settings area's domain layer, with the session and permission services. */
const projectSettingsLayers = (layers: ServerLayers) => {
  const ceilings = Layer.succeed(AuthorizationCeilings, layers.env.IDENTITY_CEILINGS);
  const access = Layer.mergeAll(
    layers.authLayer,
    layers.authorizationLayer,
    InstanceSettingsRepoLive,
  );

  return {
    quotas: Layer.mergeAll(layers.quotasLayer, access, ceilings).pipe(
      Layer.provideMerge(layers.databaseLayer),
    ),
    anomalies: Layer.mergeAll(layers.anomaliesLayer, access, ceilings).pipe(
      Layer.provideMerge(layers.databaseLayer),
    ),
    signing: Layer.mergeAll(layers.artifactSigningLayer, access, ceilings).pipe(
      Layer.provideMerge(layers.databaseLayer),
    ),
    purges: Layer.mergeAll(layers.incidentLayer, access, ProjectRepoLive).pipe(
      Layer.provideMerge(layers.databaseLayer),
    ),
  };
};

/** Effect HTTP routes outside the API contract. */
export const extraRoutes = (layers: ServerLayers) =>
  Layer.mergeAll(
    authRoutes(layers.authLayer),
    jwksRoute(layers.verifierLayer),
    oidcRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer).alias,
  );
