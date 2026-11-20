import { QuotasLive, QuotaDefaults, QuotaEvictionLive, ArtifactPurger } from "@repo/artifacts";
import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import { InstanceSettingsRepoLive, InstanceSettingsRepo } from "@repo/db";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";
import type { makePurgeInventoryLayer } from "./purge.ts";

/** Storage quotas, defaulting each organisation to its instance policy. */
export const makeQuotasLayer = ({
  env,
  databaseLayer,
  auditLayer,
}: Pick<StorageDependencies, "env" | "databaseLayer" | "auditLayer">) =>
  QuotasLive.pipe(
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

/** Evicts artifacts from over-quota projects through the purge inventory. */
export const makeQuotaEvictionLayer = (
  {
    databaseLayer,
    coordinatorLayer,
    auditLayer,
  }: Pick<StorageDependencies, "databaseLayer" | "coordinatorLayer" | "auditLayer">,
  quotasLayer: ReturnType<typeof makeQuotasLayer>,
  purgeInventoryLayer: ReturnType<typeof makePurgeInventoryLayer>,
) =>
  QuotaEvictionLive.pipe(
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
