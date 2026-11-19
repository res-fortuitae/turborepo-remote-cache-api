import { Alerts } from "@repo/mailer";
import {
  AnomaliesLive,
  AnomalyAlerts,
  AnomalyDeliveryError,
  QuotasLive,
  QuotaDefaults,
  QuotaEvictionLive,
  MultipartUploadsLive,
  MultipartBucket,
  MultipartSecret,
  IncidentPurgeLive,
  PurgeInventory,
  ArtifactPurger,
  PurgeError,
} from "@repo/artifacts";
import { PolicyGuardrailsLive } from "@repo/oidc";
import { makeMultipartBucket } from "../runtime/multipart-bucket.ts";
import { PurgeJobsLive } from "./purge-jobs.ts";
import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import { ProjectRepoLive, InstanceSettingsRepoLive, InstanceSettingsRepo } from "@repo/db";
import { AuthorizationCeilings } from "@repo/authz";
import {
  ProjectsLive,
  ProjectMaintenanceLive,
  ProjectStorage,
  ProjectRetentionRules,
} from "@repo/projects";
import { StorageAccounting, StorageAccountingLive } from "@repo/analytics";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { PlatformLayers } from "./platform.ts";
import type { AuditLayers } from "./audit.ts";
import type { NotificationLayers } from "./notifications.ts";
import type { AnalyticsLayers } from "./analytics.ts";
import type { IdentityLayers } from "./identity.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings &
    PlatformLayers &
    AuditLayers &
    NotificationLayers &
    AnalyticsLayers &
    IdentityLayers,
  | "bucket"
  | "lifecycleToken"
  | "authSecret"
  | "env"
  | "coordinator"
  | "originLayer"
  | "authConfig"
  | "databaseLayer"
  | "coordinatorLayer"
  | "limitsLayer"
  | "auditLayer"
  | "notificationsLayer"
  | "recordDeleted"
  | "authorizationLayer"
>;

/** Artifact storage domains: retention, maintenance, anomalies, quotas, purges, multipart uploads and projects. */
export const makeStorageLayers = ({
  bucket,
  lifecycleToken,
  authSecret,
  env,
  coordinator,
  originLayer,
  authConfig,
  databaseLayer,
  coordinatorLayer,
  limitsLayer,
  auditLayer,
  notificationsLayer,
  recordDeleted,
  authorizationLayer,
}: Dependencies) => {
  const retentionRulesLayer =
    Option.isSome(lifecycleToken) && env.R2_LIFECYCLE_ACCOUNT_ID && env.R2_LIFECYCLE_BUCKET
      ? Layer.effect(
          ProjectRetentionRules,
          Effect.map(lifecycleToken.value.raw, (secret) => ({
            sync: (projectId: string, prefix: string, days: number) =>
              Effect.gen(function* () {
                const token = yield* Effect.tryPromise(() => secret.get());
                const mutate = coordinator.getByName(
                  `lifecycle:${env.R2_LIFECYCLE_ACCOUNT_ID}:${env.R2_LIFECYCLE_BUCKET}`,
                ).mutateLifecycle!;
                return yield* mutate({
                  accountId: env.R2_LIFECYCLE_ACCOUNT_ID!,
                  bucketName: env.R2_LIFECYCLE_BUCKET!,
                  jurisdiction: env.R2_LIFECYCLE_JURISDICTION,
                  token,
                  projectId,
                  prefix,
                  days,
                });
              }),
            remove: (projectId: string) =>
              Effect.gen(function* () {
                const token = yield* Effect.tryPromise(() => secret.get());
                const ok = yield* coordinator.getByName(
                  `lifecycle:${env.R2_LIFECYCLE_ACCOUNT_ID}:${env.R2_LIFECYCLE_BUCKET}`,
                ).mutateLifecycle!({
                  accountId: env.R2_LIFECYCLE_ACCOUNT_ID!,
                  bucketName: env.R2_LIFECYCLE_BUCKET!,
                  jurisdiction: env.R2_LIFECYCLE_JURISDICTION,
                  token,
                  projectId,
                });
                if (!ok) return yield* Effect.fail(new Error("Lifecycle removal failed"));
                return true;
              }),
          })),
        )
      : Layer.empty;

  const maintenanceLayer = ProjectMaintenanceLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        auditLayer,
        InstanceSettingsRepoLive,
        limitsLayer,
        retentionRulesLayer,
        Layer.succeed(AuthorizationCeilings, env.IDENTITY_CEILINGS),
        Layer.effect(
          ProjectStorage,
          Effect.gen(function* () {
            const raw = yield* bucket.raw;
            const accounting = yield* StorageAccounting.pipe(
              Effect.provide(StorageAccountingLive.pipe(Layer.provide(databaseLayer))),
            );
            const coordinator = yield* CoordinatorClient;

            return {
              list: (prefix: string, cursor?: string) =>
                Effect.tryPromise(async () => {
                  const page = await raw.list({ prefix, cursor, limit: 1000 });

                  return {
                    objects: page.objects.map(({ key, uploaded }) => ({ key, uploaded })),
                    cursor: page.truncated ? page.cursor : undefined,
                  };
                }),
              delete: (keys: readonly string[]) =>
                Effect.tryPromise(() => raw.delete([...keys])).pipe(
                  Effect.andThen(recordDeleted(keys, accounting)),
                ),
              invalidateCache: (id: string) => coordinator.invalidateCache(id).pipe(Effect.asVoid),
              revoke: (id: string) =>
                coordinator
                  .revokeAll(`project:${id}`)
                  .pipe(Effect.andThen(coordinator.invalidateCache(id)), Effect.asVoid),
            };
          }),
        ).pipe(Layer.provide(coordinatorLayer)),
      ),
    ),
    Layer.provide(databaseLayer),
  );

  const anomaliesLayer = AnomaliesLive.pipe(
    Layer.provide(originLayer),
    Layer.provide(
      Layer.mergeAll(
        auditLayer,
        coordinatorLayer,
        Layer.effect(
          AnomalyAlerts,
          Effect.map(Alerts, (alerts) => ({
            notify: (alert) =>
              alerts.notify(alert).pipe(Effect.mapError(() => new AnomalyDeliveryError({}))),
          })),
        ).pipe(Layer.provide(notificationsLayer)),
      ),
    ),
    Layer.provide(databaseLayer),
  );
  const quotasLayer = QuotasLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        auditLayer,
        Layer.effect(
          QuotaDefaults,
          Effect.gen(function* () {
            const settings = yield* InstanceSettingsRepo;
            return {
              storageBytes: (org: string) =>
                settings
                  .policy(org, env.IDENTITY_CEILINGS)
                  .pipe(Effect.map((policy) => policy.quotaBytes)),
            };
          }),
        ).pipe(Layer.provide(InstanceSettingsRepoLive)),
      ),
    ),
    Layer.provide(databaseLayer),
  );
  const purgeInventoryLayer = Layer.effect(
    PurgeInventory,
    Effect.gen(function* () {
      const raw = yield* bucket.raw;
      const accounting = yield* StorageAccounting.pipe(
        Effect.provide(StorageAccountingLive.pipe(Layer.provide(databaseLayer))),
      );
      const convert = (o: {
        key: string;
        etag: string;
        size: number;
        uploaded: Date;
        customMetadata?: Record<string, string> | undefined;
      }) => ({
        key: o.key,
        etag: o.etag,
        size: o.size,
        uploaded: o.uploaded.getTime(),
        metadata: o.customMetadata ?? {},
      });
      const fail = () => new PurgeError({ message: "Purge storage or audit unavailable" });
      return {
        list: (prefix: string, cursor?: string) =>
          Effect.tryPromise(async () => {
            const page = await raw.list({
              prefix,
              cursor,
              limit: 100,
              include: ["customMetadata"],
            });
            return {
              objects: page.objects.map(convert),
              cursor: page.truncated ? page.cursor : undefined,
            };
          }).pipe(Effect.mapError(fail)),
        head: (key: string) =>
          Effect.tryPromise(() => raw.head(key)).pipe(
            Effect.map((o) => (o ? convert(o) : null)),
            Effect.mapError(fail),
          ),
        remove: (keys: readonly string[]) =>
          keys.length
            ? Effect.tryPromise(() => raw.delete([...keys])).pipe(
                Effect.andThen(recordDeleted(keys, accounting)),
                Effect.mapError(fail),
              )
            : Effect.void,
      };
    }),
  );
  const quotaEvictionLayer = QuotaEvictionLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        quotasLayer,
        purgeInventoryLayer,
        auditLayer,
        Layer.effect(
          ArtifactPurger,
          Effect.map(CoordinatorClient, (coordinator) => ({
            invalidate: coordinator.invalidateCache,
            remove: () => Effect.die("Use the quota inventory"),
          })),
        ).pipe(Layer.provide(coordinatorLayer)),
      ),
    ),
    Layer.provide(databaseLayer),
  );
  const incidentLayer = IncidentPurgeLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        PurgeJobsLive.pipe(Layer.provide(auditLayer), Layer.provide(databaseLayer)),
        purgeInventoryLayer,
        Layer.effect(
          ArtifactPurger,
          Effect.map(CoordinatorClient, (coordinator) => ({
            invalidate: coordinator.invalidateCache,
            remove: () => Effect.die("Use the batch purge inventory"),
          })),
        ).pipe(Layer.provide(coordinatorLayer)),
      ),
    ),
  );
  const multipartLayer = MultipartUploadsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.effect(MultipartSecret, authSecret),
        Layer.effect(MultipartBucket, Effect.map(bucket.raw, makeMultipartBucket)),
      ),
    ),
  );

  const projectsLayer = ProjectsLive.pipe(
    Layer.provide(PolicyGuardrailsLive),
    Layer.provide(
      Layer.mergeAll(
        ProjectRepoLive,
        InstanceSettingsRepoLive,
        authorizationLayer,
        auditLayer,
        authConfig,
        limitsLayer,
      ),
    ),
    Layer.provide(databaseLayer),
  );

  return {
    retentionRulesLayer,
    maintenanceLayer,
    anomaliesLayer,
    quotasLayer,
    purgeInventoryLayer,
    quotaEvictionLayer,
    incidentLayer,
    multipartLayer,
    projectsLayer,
  };
};

export type StorageLayers = ReturnType<typeof makeStorageLayers>;
