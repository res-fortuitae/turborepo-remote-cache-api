import { IncidentPurgeLive, PurgeInventory, ArtifactPurger, PurgeError } from "@repo/artifacts";
import { PurgeJobsLive } from "../purge-jobs.ts";
import * as Effect from "effect/Effect";
import { CoordinatorClient } from "@repo/coordinator";
import { StorageAccounting, StorageAccountingLive } from "@repo/analytics";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";

/** The purge view of the artifact bucket: metadata listing, head and accounted removal. */
export const makePurgeInventoryLayer = ({
  bucket,
  databaseLayer,
  recordDeleted,
}: Pick<StorageDependencies, "bucket" | "databaseLayer" | "recordDeleted">) =>
  Layer.effect(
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

/** Incident purges run as batch jobs over the purge inventory. */
export const makeIncidentLayer = (
  {
    databaseLayer,
    coordinatorLayer,
    auditLayer,
  }: Pick<StorageDependencies, "databaseLayer" | "coordinatorLayer" | "auditLayer">,
  purgeInventoryLayer: ReturnType<typeof makePurgeInventoryLayer>,
) =>
  IncidentPurgeLive.pipe(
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
