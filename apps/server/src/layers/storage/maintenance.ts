import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import { InstanceSettingsRepoLive } from "@repo/db";
import { AuthorizationCeilings } from "@repo/authz";
import { ProjectMaintenanceLive, ProjectStorage } from "@repo/projects";
import { StorageAccounting, StorageAccountingLive } from "@repo/analytics";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";
import type { makeRetentionRulesLayer } from "./retention.ts";

/** Project maintenance over the artifact bucket: listing, deletion, cache invalidation and revocation. */
export const makeMaintenanceLayer = (
  {
    bucket,
    env,
    databaseLayer,
    coordinatorLayer,
    limitsLayer,
    auditLayer,
    recordDeleted,
  }: Pick<
    StorageDependencies,
    | "bucket"
    | "env"
    | "databaseLayer"
    | "coordinatorLayer"
    | "limitsLayer"
    | "auditLayer"
    | "recordDeleted"
  >,
  retentionRulesLayer: ReturnType<typeof makeRetentionRulesLayer>,
) =>
  ProjectMaintenanceLive.pipe(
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
