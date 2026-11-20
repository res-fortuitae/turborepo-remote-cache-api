import { Anomalies } from "@repo/artifacts";
import { DeveloperTokensLive, DpopVerifierLive, ExchangeAnomalies } from "@repo/credentials";
import {
  InstanceSettingsRepoLive,
  ProjectRepoLive,
  ReplayGuardLive,
  TrustPolicyRepoLive,
} from "@repo/db";
import {
  ExchangeConfig,
  OidcExchangeLive,
  PolicyGuardrailsLive,
  TrustPolicyMatcherLive,
} from "@repo/oidc";
import { ExchangeRateLimiter, RateLimiter } from "@repo/ratelimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { AuditLayers } from "./audit.ts";
import type { IdentityLayers } from "./identity.ts";
import type { PlatformLayers } from "./platform.ts";
import type { StorageLayers } from "./storage/index.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings & PlatformLayers & AuditLayers & IdentityLayers & StorageLayers,
  | "env"
  | "databaseLayer"
  | "rateLimitLayer"
  | "auditLayer"
  | "authLayer"
  | "authorizationLayer"
  | "oidcVerifierLayer"
  | "tokenSignerLayer"
  | "artifactSigningLayer"
  | "anomaliesLayer"
>;

/** Cache token issuance: the CI OIDC exchange and developer tokens for signed-in users. */
export const makeTokenLayers = ({
  env,
  databaseLayer,
  rateLimitLayer,
  auditLayer,
  authLayer,
  authorizationLayer,
  oidcVerifierLayer,
  tokenSignerLayer,
  artifactSigningLayer,
  anomaliesLayer,
}: Dependencies) => {
  // Per-org exchange budget; the per-IP guard in front of the route is separate.
  const exchangeRateLimiter = Layer.effect(
    ExchangeRateLimiter,
    Effect.gen(function* () {
      const limiter = yield* RateLimiter;

      return {
        allow: (key: string) =>
          limiter
            .check(key, { name: "oidc-exchange", limit: 600, period: 60 })
            .pipe(Effect.as(true), Effect.catchTags({ RateLimited: () => Effect.succeed(false) })),
      };
    }).pipe(Effect.provide(rateLimitLayer)),
  );

  const oidcExchangeLayer = OidcExchangeLive.pipe(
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
        exchangeRateLimiter,
      ),
    ),
    Layer.provide(databaseLayer),
  );

  const developerTokensLayer = DeveloperTokensLive.pipe(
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
  );

  return { oidcExchangeLayer, developerTokensLayer };
};

export type TokenLayers = ReturnType<typeof makeTokenLayers>;
