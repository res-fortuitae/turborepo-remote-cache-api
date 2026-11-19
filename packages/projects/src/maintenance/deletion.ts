import { schema } from "@repo/db";
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { MaintenanceContext } from "./context.ts";
import { artifactPrefix } from "./storage.ts";

/** One page of the oldest pending project deletion, with backoff on failure. */
export const advanceProjectDeletion = (
  { database, storage, audit, rules }: MaintenanceContext,
  now: number,
) =>
  Effect.gen(function* () {
    const [job] = yield* database.query("Projects.pendingDeletion", (db) =>
      db
        .select()
        .from(schema.projectDeletion)
        .where(
          and(
            isNull(schema.projectDeletion.completedAt),
            lte(schema.projectDeletion.nextAttemptAt, now),
          ),
        )
        .orderBy(asc(schema.projectDeletion.requestedAt))
        .limit(1),
    );
    if (job)
      yield* Effect.gen(function* () {
        // Retrying after an interrupted tick may bump twice; both epochs revoke prior tokens.
        yield* storage.revoke(job.projectId);
        const page = yield* storage.list(
          artifactPrefix(job.orgId, job.projectId),
          job.cursor ?? undefined,
        );
        if (page.objects.length > 0)
          yield* storage.delete(page.objects.map((object) => object.key));
        else if (page.cursor === undefined) {
          if (rules._tag === "Some") yield* rules.value.remove(job.projectId);
          yield* audit.commit(
            {
              scope: "org",
              orgId: job.orgId,
              projectId: job.projectId,
              actor: {
                type: "system",
                id: "project-maintenance",
                display: "Project maintenance",
              },
              action: "project.deleted",
              target: { type: "project", id: job.projectId },
              outcome: "allow",
              ip: "",
              userAgent: "",
              requestId: crypto.randomUUID(),
              metadata: {},
            },
            (db) => [
              db
                .delete(schema.projectGrant)
                .where(eq(schema.projectGrant.projectId, job.projectId)),
              db.delete(schema.trustPolicy).where(eq(schema.trustPolicy.projectId, job.projectId)),
              db.delete(schema.rollup).where(eq(schema.rollup.projectId, job.projectId)),
              db
                .delete(schema.projectRetention)
                .where(eq(schema.projectRetention.projectId, job.projectId)),
              db.delete(schema.quotaConfig).where(eq(schema.quotaConfig.projectId, job.projectId)),
              db
                .delete(schema.quotaReservation)
                .where(eq(schema.quotaReservation.projectId, job.projectId)),
              db.delete(schema.quotaUsage).where(eq(schema.quotaUsage.projectId, job.projectId)),
              db
                .delete(schema.quotaEviction)
                .where(eq(schema.quotaEviction.projectId, job.projectId)),
              db
                .delete(schema.artifactSigningKey)
                .where(eq(schema.artifactSigningKey.projectId, job.projectId)),
              db
                .delete(schema.artifactSigningSettings)
                .where(eq(schema.artifactSigningSettings.projectId, job.projectId)),
              db
                .delete(schema.anomalyConfig)
                .where(eq(schema.anomalyConfig.projectId, job.projectId)),
              db
                .delete(schema.anomalyState)
                .where(eq(schema.anomalyState.projectId, job.projectId)),
              db
                .delete(schema.anomalyIdentity)
                .where(eq(schema.anomalyIdentity.projectId, job.projectId)),
              db.delete(schema.anomalyHour).where(eq(schema.anomalyHour.projectId, job.projectId)),
              db
                .delete(schema.apikey)
                .where(
                  sql`${schema.apikey.id} in (select id from cache_api_key where project_id = ${job.projectId})`,
                ),
              ...[
                schema.projectUsage,
                schema.artifactUsage,
                schema.usageHourly,
                schema.usageDaily,
                schema.usageInventory,
                schema.cacheApiKey,
                schema.artifactOperation,
                schema.anomalyIncident,
                schema.artifactPurgeJob,
              ].map((table) => db.delete(table).where(eq(table.projectId, job.projectId))),
              db.delete(schema.project).where(eq(schema.project.id, job.projectId)),
              db
                .update(schema.projectDeletion)
                .set({ completedAt: now })
                .where(eq(schema.projectDeletion.projectId, job.projectId)),
            ],
          );
        }
        if (page.cursor !== undefined)
          yield* database.query("Projects.deletionProgress", (db) =>
            db
              .update(schema.projectDeletion)
              .set({ cursor: page.cursor })
              .where(eq(schema.projectDeletion.projectId, job.projectId)),
          );
        else if (page.objects.length > 0 && job.cursor !== null)
          yield* database.query("Projects.deletionRestart", (db) =>
            db
              .update(schema.projectDeletion)
              .set({ cursor: null })
              .where(eq(schema.projectDeletion.projectId, job.projectId)),
          );
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logError("Project deletion failed; backing off", {
              projectId: job.projectId,
            });
            yield* database.query("Projects.deletionBackoff", (db) =>
              db
                .update(schema.projectDeletion)
                .set({
                  attempts: job.attempts + 1,
                  nextAttemptAt: now + Math.min(3_600_000, 60_000 * 2 ** Math.min(job.attempts, 6)),
                  lastError: "Project deletion failed; see maintenance logs",
                })
                .where(eq(schema.projectDeletion.projectId, job.projectId)),
            );
          }),
        ),
      );
  });
