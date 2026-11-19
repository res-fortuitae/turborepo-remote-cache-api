import { Anomalies } from "@repo/artifacts";
import { anomalyPath, anomaliesRoute } from "./admin/anomalies.ts";
import { ExchangeAnomalies, DeveloperTokensLive, DpopVerifierLive } from "@repo/credentials";
import { quotaPath, quotasRoute } from "./admin/quotas.ts";
import { analyticsPath, analyticsRoute } from "./analytics/analytics.ts";
import { auditPath, auditRoute } from "./audit/audit.ts";
import { AuditReaderLive } from "@repo/audit";
import { healthRoute } from "./instance/health.ts";
import { selftestRoute } from "./instance/selftest.ts";
import { developerTokenRoute } from "./tokens/developer-tokens.ts";
import { artifactSigningRoute, signingPath } from "./admin/artifact-signing.ts";
import {
  PolicyGuardrailsLive,
  OidcExchangeLive,
  TrustPolicyMatcherLive,
  ExchangeConfig,
} from "@repo/oidc";
import { purgeRoute, purgePath } from "./admin/purge.ts";
import { ExchangeRateLimiter, RateLimiter as RequestRateLimiter } from "@repo/ratelimit";
import { oidcExchangeGuard } from "./middleware/request-guards.ts";
import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import {
  Database as DatabaseService,
  schema,
  ReplayGuardLive,
  ProjectRepoLive,
  TrustPolicyRepoLive,
  InstanceSettingsRepoLive,
} from "@repo/db";
import { AuthorizationCeilings } from "@repo/authz";
import { isProjectsPath, projectsRoute } from "./admin/projects.ts";
import { cacheTokenJwksRoute, oidcRoute } from "./tokens/oidc.ts";
import { AnalyticsQueryLive } from "@repo/analytics";
import { capabilitiesRoute } from "./instance/capabilities.ts";
import * as Layer from "effect/Layer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { authRoute, isAuthPath } from "./auth/auth.ts";
import { withSecurityHeaders } from "./middleware/security-headers.ts";
import { makeArtifactRoutes } from "./cache/artifacts.ts";
import type { ServerLayers } from "../layers/index.ts";

/** Route each request path to its handler. */
export const makeRouter = (layers: ServerLayers) => {
  const artifacts = makeArtifactRoutes(layers);
  const {
    originLayer,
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
    historyLayer,
    drilldownLayer,
    authorizationLayer,
    verifierLayer,
    authLayer,
    oidcVerifierLayer,
    tokenSignerLayer,
    artifactSigningLayer,
    anomaliesLayer,
    quotasLayer,
    incidentLayer,
    projectsLayer,
  } = layers;

  const jwks = cacheTokenJwksRoute(verifierLayer);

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
  const developerTokens = developerTokenRoute(
    DeveloperTokensLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          authLayer,
          authorizationLayer,
          tokenSignerLayer,
          artifactSigningLayer,
          auditLayer,
          rateLimitLayer,
          ProjectRepoLive,
          InstanceSettingsRepoLive,
        ),
      ),
      Layer.provide(databaseLayer),
    ),
  );
  const oidc = oidcRoute(
    OidcExchangeLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.effect(
            ExchangeAnomalies,
            Effect.map(Anomalies, (a) => ({ checkWrite: a.checkWrite, observe: a.observe })),
          ).pipe(Layer.provide(anomaliesLayer)),
          oidcVerifierLayer,
          DpopVerifierLive.pipe(Layer.provide(ReplayGuardLive)),
          TrustPolicyMatcherLive,
          PolicyGuardrailsLive,
          tokenSignerLayer,
          artifactSigningLayer,
          auditLayer,
          ProjectRepoLive,
          TrustPolicyRepoLive,
          InstanceSettingsRepoLive,
          Layer.succeed(ExchangeConfig, env.IDENTITY_CEILINGS),
          Layer.effect(
            ExchangeRateLimiter,
            Effect.gen(function* () {
              const limiter = yield* RequestRateLimiter;
              return {
                allow: (key: string) =>
                  limiter
                    .check(key, {
                      name: "oidc-exchange",
                      limit: 600,
                      period: 60,
                    })
                    .pipe(
                      Effect.as(true),
                      Effect.catchTag("RateLimited", () => Effect.succeed(false)),
                    ),
              };
            }).pipe(Effect.provide(rateLimitLayer)),
          ),
        ),
      ),
      Layer.provide(databaseLayer),
    ),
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

  const audit = auditRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        authLayer,
        authorizationLayer,
        auditLayer,
        AuditReaderLive.pipe(Layer.provide(historyLayer)),
      ).pipe(Layer.provide(databaseLayer)),
    ),
    Effect.catch(() =>
      HttpServerResponse.json(
        { message: "Audit unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

  const analytics = analyticsRoute.pipe(
    Effect.provide(
      Layer.mergeAll(
        authLayer,
        authorizationLayer,
        ProjectRepoLive,
        AnalyticsQueryLive,
        drilldownLayer,
      ).pipe(Layer.provide(databaseLayer)),
    ),
    Effect.catchCause(() =>
      HttpServerResponse.json(
        { message: "Analytics unavailable" },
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

    if (pathname === "/.well-known/jwks.json") return yield* jwks;

    if (pathname === "/oidc/exchange" || pathname === "/api/oidc/exchange") {
      const denied = yield* oidcExchangeGuard.pipe(Effect.provide(rateLimitLayer), Effect.result);

      if (denied._tag === "Failure")
        return yield* HttpServerResponse.json(
          { code: denied.failure.code, message: denied.failure.message },
          {
            status: denied.failure.status,
            headers: denied.failure.retryAfter
              ? { "Retry-After": String(denied.failure.retryAfter) }
              : {},
          },
        );
      return yield* oidc;
    }

    if (pathname === "/healthz")
      return request.method === "GET" ? yield* health : HttpServerResponse.empty({ status: 405 });
    if (pathname === "/api/instance/selftest") return yield* selftest;

    if (anomalyPath.test(pathname)) return yield* anomalySettings;
    if (quotaPath.test(pathname)) return yield* quotaSettings;
    if (signingPath.test(pathname)) return yield* signingSettings;
    if (pathname === "/tokens/dev") return yield* developerTokens;

    if (pathname === "/api/instance/capabilities") return yield* report;

    if (analyticsPath.test(pathname)) return yield* analytics;

    if (auditPath.test(pathname)) return yield* audit;

    if (purgePath.test(pathname)) return yield* purge;

    if (isProjectsPath(pathname)) return yield* projects;

    return yield* isAuthPath(pathname) ? auth : artifacts;
  }).pipe(Effect.provide(originLayer), withSecurityHeaders);

  return router;
};
