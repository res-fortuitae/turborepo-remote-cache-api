import { schema } from "@repo/db";
import { asc, inArray, lt } from "drizzle-orm";
import { Effect } from "effect";
import type { MaintenanceContext } from "./context.ts";

const HISTORY_PRUNE_BATCH = 500;

/** Bounded cleanup of notification and artifact operation history. */
export const pruneHistory = ({ database, limits }: MaintenanceContext, now: number) =>
  Effect.gen(function* () {
    const cutoff = now - (limits.maintenanceRetentionDays ?? 90) * 86_400_000;
    for (const table of [schema.notification, schema.artifactOperation]) {
      yield* database
        .query("Projects.pruneHistory", (db) =>
          db
            .delete(table)
            .where(
              inArray(
                table.id,
                db
                  .select({ id: table.id })
                  .from(table)
                  .where(lt(table.createdAt, cutoff))
                  .orderBy(asc(table.createdAt))
                  .limit(HISTORY_PRUNE_BATCH),
              ),
            ),
        )
        .pipe(
          Effect.catch((error) => Effect.logError("Maintenance history pruning failed", error)),
        );
    }
  });
