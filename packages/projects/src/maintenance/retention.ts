import { schema } from "@repo/db";
import { eq, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { MaintenanceContext } from "./context.ts";
import { artifactPrefix } from "./storage.ts";

/** One retention page for the least recently scanned project. */
export const sweepRetention = (
  { database, storage, settings, limits, ceilings, rules }: MaintenanceContext,
  now: number,
) =>
  Effect.gen(function* () {
    const [candidate] = yield* database.query("Projects.retentionCandidate", (db) =>
      db
        .select({
          project: schema.project,
          state: schema.projectRetention,
        })
        .from(schema.project)
        .leftJoin(schema.projectRetention, eq(schema.projectRetention.projectId, schema.project.id))
        .leftJoin(schema.projectDeletion, eq(schema.projectDeletion.projectId, schema.project.id))
        .where(isNull(schema.projectDeletion.projectId))
        .orderBy(sql`coalesce(${schema.projectRetention.scannedAt}, 0)`, schema.project.id)
        .limit(1),
    );
    if (!candidate) return;
    const project = candidate.project;
    const policy = yield* settings.policy(project.orgId, ceilings);
    const days = Math.min(
      project.retentionDays ?? limits.retentionDays,
      limits.retentionDays,
      policy.retentionDays,
    );
    if (rules._tag === "Some")
      yield* rules.value
        .sync(project.id, artifactPrefix(project.orgId, project.id), days)
        .pipe(
          Effect.catch((error) =>
            Effect.logError("Native retention unavailable; using sweeper", error),
          ),
        );
    const page = yield* storage.list(
      artifactPrefix(project.orgId, project.id),
      candidate.state?.cursor ?? undefined,
    );
    const expired = page.objects.filter(
      (object) => object.uploaded.getTime() <= now - days * 86_400_000,
    );
    if (expired.length) yield* storage.delete(expired.map((object) => object.key));
    // Always retry invalidation, even if a previous attempt deleted the objects but
    // failed to bump the generation. Do not advance the cursor until it succeeds.
    yield* storage.invalidateCache(project.id);
    // Round-robin even when a prefix spans many pages; a failed page never advances its cursor.
    yield* database.query("Projects.retentionProgress", (db) =>
      db
        .insert(schema.projectRetention)
        .values({ projectId: project.id, cursor: page.cursor ?? null, scannedAt: now })
        .onConflictDoUpdate({
          target: schema.projectRetention.projectId,
          set: { cursor: page.cursor ?? null, scannedAt: now },
        }),
    );
  });
