import { authStorageLayer } from "../config/residency-storage.ts";
import {
  ArtifactEncryptionSecret,
  ArtifactSigningLive,
  ApiKeyVerifierLive,
  CredentialResolverLive,
  LegacyCredentialConfig,
  CacheTokenVerifierLive,
  DpopVerifierLive,
  CacheTokenSignerLive,
  CacheTokenConfigLive,
  KeyStoreLive,
  SigningKeySecret,
} from "@repo/credentials";
import {
  makeIsolateOidcVerifierLayer,
  OidcVerifierConfig,
  ConfiguredIssuerRegistry,
  CustomIssuerConfig,
  JwksCacheLive,
  KvNamespace,
} from "@repo/oidc";
import * as Effect from "effect/Effect";
import { ApiKeyEpochs, AuthLive, AuthKvNamespace } from "@repo/auth";
import { CoordinatorClient } from "@repo/coordinator";
import { ReplayGuardLive, InstanceSettingsRepoLive, InstanceSettingsRepo } from "@repo/db";
import { AuthorizationDatabaseLive, AuthorizationCeilings } from "@repo/authz";
import { AuthorizationAuditLive } from "@repo/projects";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { PlatformLayers } from "./platform.ts";
import type { AuditLayers } from "./audit.ts";
import type { NotificationLayers } from "./notifications.ts";

const isolateOidcVerifierLayer = makeIsolateOidcVerifierLayer();

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings & PlatformLayers & AuditLayers & NotificationLayers,
  | "kv"
  | "signingSecret"
  | "authSecret"
  | "token"
  | "env"
  | "residency"
  | "coordinator"
  | "authConfig"
  | "databaseLayer"
  | "selectedLayers"
  | "coordinatorLayer"
  | "limitsLayer"
  | "authorizationAuditBackgroundLayer"
  | "rateLimitLayer"
  | "auditLayer"
  | "mailerLayer"
  | "notificationsLayer"
>;

/** Authentication, authorization and credential verification layers. */
export const makeIdentityLayers = ({
  kv,
  signingSecret,
  authSecret,
  token,
  env,
  residency,
  coordinator,
  authConfig,
  databaseLayer,
  selectedLayers,
  coordinatorLayer,
  limitsLayer,
  authorizationAuditBackgroundLayer,
  rateLimitLayer,
  auditLayer,
  mailerLayer,
  notificationsLayer,
}: Dependencies) => {
  const authorizationLayer = AuthorizationDatabaseLive.pipe(
    Layer.provide(
      AuthorizationAuditLive.pipe(
        Layer.provide(auditLayer),
        Layer.provide(authorizationAuditBackgroundLayer),
      ),
    ),
    Layer.provide(Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS)),
  );

  const verifierLayer = CacheTokenVerifierLive.pipe(
    Layer.provide(databaseLayer),
    Layer.provide(
      Layer.mergeAll(
        coordinatorLayer,
        CacheTokenConfigLive,
        KeyStoreLive.pipe(Layer.provide(Layer.effect(SigningKeySecret, signingSecret.raw))),
      ),
    ),
  );

  const authLayer = AuthLive.pipe(
    Layer.provide(rateLimitLayer),
    Layer.provide(
      Layer.mergeAll(
        Layer.effect(
          ApiKeyEpochs,
          Effect.map(CoordinatorClient, (client) => ({
            read: (scope) => coordinator.getByName(`epoch:${scope}`).revocationEpoch(),
            bump: client.revokeAll,
          })),
        ).pipe(Layer.provide(coordinatorLayer)),
        auditLayer,
        Layer.unwrap(Effect.sync(() => authStorageLayer(residency()))).pipe(
          Layer.provide(Layer.effect(AuthKvNamespace, kv.raw)),
        ),
        authConfig,
        selectedLayers,
        mailerLayer,
        notificationsLayer,
      ),
    ),
    Layer.provide(databaseLayer),
  );

  const cacheAuthorizationLayer = Layer.mergeAll(
    coordinatorLayer,
    authorizationLayer,
    AuthorizationAuditLive.pipe(
      Layer.provide(auditLayer),
      Layer.provide(authorizationAuditBackgroundLayer),
    ),
    DpopVerifierLive.pipe(Layer.provide(ReplayGuardLive)),
    CredentialResolverLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          verifierLayer,
          ApiKeyVerifierLive.pipe(Layer.provide(authLayer)),
          Layer.succeed(LegacyCredentialConfig, {
            enabled: env.LEGACY_TOKEN_ENABLED,
            token,
          }),
        ),
      ),
    ),

    InstanceSettingsRepoLive,
    limitsLayer,
    Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS),
  ).pipe(Layer.provideMerge(databaseLayer));

  const oidcVerifierLayer = isolateOidcVerifierLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        ConfiguredIssuerRegistry.pipe(
          Layer.provide(Layer.succeed(CustomIssuerConfig, env.OIDC_CUSTOM_ISSUERS ?? [])),
        ),
        ReplayGuardLive,
        JwksCacheLive.pipe(Layer.provide(Layer.effect(KvNamespace, kv.raw))),
        Layer.effect(
          OidcVerifierConfig,
          Effect.gen(function* () {
            const settings = yield* InstanceSettingsRepo;
            const policy = yield* settings.policy("", env.IDENTITY_CEILINGS);
            return {
              allowedIssuers: policy.allowedOidcIssuers,
              maxTokenAgeSeconds: 600,
              clockSkewSeconds: 30,
            };
          }),
        ).pipe(Layer.provide(InstanceSettingsRepoLive)),
      ),
    ),
  );
  const tokenSignerLayer = CacheTokenSignerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        coordinatorLayer,
        CacheTokenConfigLive,
        KeyStoreLive.pipe(Layer.provide(Layer.effect(SigningKeySecret, signingSecret.raw))),
      ),
    ),
  );
  const artifactSigningLayer = ArtifactSigningLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        databaseLayer,
        auditLayer,
        Layer.effect(
          ArtifactEncryptionSecret,
          Effect.map(authSecret.raw, (secret) => ({
            get: Effect.tryPromise(() => secret.get()).pipe(Effect.map(Redacted.make)),
          })),
        ),
      ),
    ),
  );

  return {
    authorizationLayer,
    verifierLayer,
    authLayer,
    cacheAuthorizationLayer,
    oidcVerifierLayer,
    tokenSignerLayer,
    artifactSigningLayer,
  };
};

export type IdentityLayers = ReturnType<typeof makeIdentityLayers>;
