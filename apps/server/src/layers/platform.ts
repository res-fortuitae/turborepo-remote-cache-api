import { MULTIPART_PART_BYTES, MAX_MULTIPART_PARTS } from "@repo/api-spec";
import { RateLimiterLive, RateLimitBinding } from "@repo/ratelimit";
import { type RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import { CoordinatorClientLive, CoordinatorNamespace } from "@repo/coordinator";
import { D1Client, DatabaseLive } from "@repo/db";
import { ProjectLimits, AuthorizationAuditBackground } from "@repo/projects";
import {
  AuthConfig,
  CanonicalOrigin,
  OidcAudience,
  resolveOriginSettings,
} from "@repo/deploy-config";
import { Capabilities, DeploymentCapabilities, capabilityLayers } from "../config/capabilities.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { WorkerBindings } from "../runtime/bindings.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings,
  | "d1"
  | "rateBindings"
  | "authSecret"
  | "githubSecret"
  | "env"
  | "publicUrl"
  | "coordinator"
  | "execution"
>;

/** Cross-cutting layers: database, origin, auth configuration, coordinator, limits and rate limiting. */
export const makePlatformLayers = ({
  d1,
  rateBindings,
  authSecret,
  githubSecret,
  env,
  publicUrl,
  coordinator,
  execution,
}: Dependencies) =>
  Effect.gen(function* () {
    const originLayer = Layer.unwrap(
      Effect.map(publicUrl, (url) => {
        const settings = resolveOriginSettings(new URL(url).origin, env.OIDC_AUDIENCES);

        return Layer.mergeAll(
          Layer.succeed(CanonicalOrigin, settings.canonicalOrigin),
          Layer.succeed(OidcAudience, settings.oidcAudiences),
        );
      }),
    );

    const authConfig = Layer.effect(
      AuthConfig,
      Effect.gen(function* () {
        const origin = yield* CanonicalOrigin;
        const clientId = env.GITHUB_CLIENT_ID;

        const github =
          Option.isSome(githubSecret) && clientId !== undefined
            ? { clientId, clientSecret: yield* githubSecret.value }
            : undefined;

        return {
          secret: yield* authSecret,
          baseURL: origin,
          trustedOrigins: [origin],
          github,
          groups: env.GROUP_LIMITS,
          bootstrapOwnerEmail: env.BOOTSTRAP_OWNER_EMAIL,
          identityCeilings: env.IDENTITY_CEILINGS,
        };
      }),
    );

    // D1 and KV bindings resolve per request (see @repo/db's README).
    const databaseLayer = DatabaseLive.pipe(Layer.provide(Layer.effect(D1Client, d1.raw)));

    // Bindings are absent while Alchemy plans; fall back to the build-time report.
    const capabilities = env.CAPABILITIES ?? (yield* DeploymentCapabilities);

    if (capabilities === undefined)
      return yield* Effect.die(new Error("Missing deployment capabilities"));

    const selectedLayers = capabilityLayers.pipe(
      Layer.provide(Layer.succeed(Capabilities, capabilities)),
      Layer.provide(databaseLayer),
    );
    const coordinatorLayer = CoordinatorClientLive.pipe(
      Layer.provide(Layer.succeed(CoordinatorNamespace, coordinator)),
    );

    const limitsLayer = Layer.succeed(ProjectLimits, {
      retentionDays: env.PROJECT_RETENTION_DAYS,
      maintenanceRetentionDays: env.MAINTENANCE_RETENTION_DAYS,
      maxArtifactBytes: Math.min(
        env.MAX_ARTIFACT_BYTES,
        MULTIPART_PART_BYTES * MAX_MULTIPART_PARTS,
      ),
    });

    const authorizationAuditBackgroundLayer = Layer.effect(
      AuthorizationAuditBackground,
      Effect.gen(function* () {
        const context = yield* Effect.context<RuntimeContext>();
        return (effect: Effect.Effect<void>) =>
          execution.waitUntil(effect).pipe(Effect.provideContext(context));
      }),
    );

    const rateLimitLayer = RateLimiterLive.pipe(
      Layer.provide(
        Layer.effect(
          RateLimitBinding,
          Effect.gen(function* () {
            const context = yield* Effect.context<RuntimeContext>();

            return {
              stage: JSON.stringify([yield* CanonicalOrigin, env.RATE_LIMIT_STAGE]),
              limit: (key, bucket) => {
                const binding = rateBindings.find(
                  (entry) => entry.limit === bucket.limit && entry.period === bucket.period,
                );

                return binding
                  ? binding.client.limit({ key }).pipe(Effect.provideContext(context))
                  : Effect.fail("Unsupported rate limit bucket");
              },
            } satisfies typeof RateLimitBinding.Service;
          }),
        ),
      ),
    );

    return {
      originLayer,
      authConfig,
      databaseLayer,
      capabilities,
      selectedLayers,
      coordinatorLayer,
      limitsLayer,
      authorizationAuditBackgroundLayer,
      rateLimitLayer,
    };
  });

export type PlatformLayers = Effect.Success<ReturnType<typeof makePlatformLayers>>;
