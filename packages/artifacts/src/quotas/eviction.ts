import { Database, schema } from "@repo/db";
import { AuditLog } from "@repo/audit";
import { Clock, Context, Effect, Layer } from "effect";
import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import { PurgeInventory } from "../incident.ts";
import { ArtifactPurger } from "../purge.ts";
import { QuotaUnavailable } from "./errors.ts";
import { systemEvent } from "./model.ts";
import { Quotas } from "./service.ts";

export class QuotaEviction extends Context.Service<
  QuotaEviction,
  { readonly tick: Effect.Effect<void, QuotaUnavailable> }
>()("@repo/artifacts/QuotaEviction") {}
export const QuotaEvictionLive = Layer.effect(
  QuotaEviction,
  Effect.gen(function* () {
    const db = yield* Database,
      quotas = yield* Quotas,
      inventory = yield* PurgeInventory,
      purger = yield* ArtifactPurger,
      audit = yield* AuditLog;
    return {
      tick: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const [job] = yield* db.query("Quota.evictionNext", (q) =>
          q
            .select()
            .from(schema.quotaEviction)
            .where(
              and(
                ne(schema.quotaEviction.state, "complete"),
                lt(schema.quotaEviction.leaseUntil, now),
              ),
            )
            .orderBy(schema.quotaEviction.startedAt)
            .limit(1),
        );
        if (!job) return;
        const claimed = yield* db.query("Quota.evictionClaim", (q) =>
          q
            .update(schema.quotaEviction)
            .set({ leaseUntil: now + 120000 })
            .where(
              and(
                eq(schema.quotaEviction.projectId, job.projectId),
                lt(schema.quotaEviction.leaseUntil, now),
              ),
            )
            .returning({ id: schema.quotaEviction.id }),
        );
        if (!claimed.length) return;
        const run = Effect.gen(function* () {
          const scope = { orgId: job.orgId, projectId: job.projectId };
          const reservations = yield* db.query("Quota.evictionInflight", (q) =>
            q
              .select()
              .from(schema.quotaReservation)
              .where(
                and(
                  eq(schema.quotaReservation.projectId, job.projectId),
                  gt(schema.quotaReservation.expiresAt, now),
                ),
              ),
          );
          const current = yield* quotas.status(scope);
          const done =
            current.project.usage.storageBytes < current.project.limits.storageBytes * 0.9 &&
            current.org.usage.storageBytes < current.org.limits.storageBytes * 0.9;
          const complete = (reason: string) =>
            audit.commit(
              {
                ...systemEvent(scope, "quota.eviction.complete"),
                metadata: {
                  jobId: job.id,
                  removed: job.removed,
                  removedBytes: job.removedBytes,
                  reason,
                },
              },
              (q) => [
                ...(reason === "no_more_artifacts"
                  ? [
                      q
                        .delete(schema.artifactUsage)
                        .where(eq(schema.artifactUsage.projectId, job.projectId)),
                      q
                        .update(schema.projectUsage)
                        .set({ bytes: 0 })
                        .where(eq(schema.projectUsage.projectId, job.projectId)),
                    ]
                  : []),
                q
                  .update(schema.quotaEviction)
                  .set({ state: "complete", candidates: [], cursor: null })
                  .where(eq(schema.quotaEviction.projectId, job.projectId)),
                ...[
                  ["evictions", job.removed],
                  ["evictedBytes", job.removedBytes],
                ].map(([metric, value]) =>
                  q
                    .insert(schema.rollup)
                    .values({
                      ...scope,
                      bucketStart: Math.floor(now / 3600000) * 3600000,
                      metric: String(metric),
                      value: Number(value),
                    })
                    .onConflictDoUpdate({
                      target: [
                        schema.rollup.orgId,
                        schema.rollup.projectId,
                        schema.rollup.bucketStart,
                        schema.rollup.metric,
                      ],
                      set: { value: sql`${schema.rollup.value} + ${Number(value)}` },
                    }),
                ),
              ],
            );
          if (done) {
            yield* complete("below_90_percent");
            return;
          }
          const prefix = `${job.orgId}/${job.projectId}/`;
          if (job.state === "scanning") {
            const page = yield* inventory.list(prefix, job.cursor ?? undefined);
            const candidates = [
              ...job.candidates,
              ...page.objects
                .filter(
                  (object) =>
                    object.key.startsWith(prefix) &&
                    !reservations.some((row) => object.key === `${prefix}${row.hash}`) &&
                    /^[a-fA-F0-9]+$/.test(object.key.slice(prefix.length)),
                )
                .map((object) => ({
                  key: object.key,
                  etag: object.etag,
                  size: object.size,
                  uploaded: Number.isFinite(Date.parse(object.metadata.uploadedAt ?? ""))
                    ? Date.parse(object.metadata.uploadedAt!)
                    : object.uploaded,
                })),
            ]
              .sort((a, b) => a.uploaded - b.uploaded || a.key.localeCompare(b.key))
              .slice(0, 100);
            if (!page.cursor && candidates.length === 0 && reservations.length === 0) {
              yield* complete("no_more_artifacts");
              return;
            }
            yield* db.query("Quota.evictionScan", (q) =>
              q
                .update(schema.quotaEviction)
                .set({
                  candidates,
                  cursor: page.cursor ?? null,
                  state: page.cursor ? "scanning" : "deleting",
                })
                .where(eq(schema.quotaEviction.projectId, job.projectId)),
            );
            return;
          }
          let removed = job.removed,
            removedBytes = job.removedBytes,
            processed = 0;
          for (const candidate of job.candidates.slice(0, 25)) {
            if (reservations.some((row) => candidate.key === `${prefix}${row.hash}`)) {
              processed++;
              continue;
            }
            const object = yield* inventory.head(candidate.key);
            if (object && object.etag !== candidate.etag) {
              processed++;
              continue;
            }
            yield* inventory.remove([candidate.key]);
            if (object) {
              removed++;
              removedBytes += object.size;
            }
            processed++;
            yield* purger.invalidate(job.projectId);
            const status = yield* quotas.status(scope);
            if (
              status.project.usage.storageBytes < status.project.limits.storageBytes * 0.9 &&
              status.org.usage.storageBytes < status.org.limits.storageBytes * 0.9
            )
              break;
          }
          const candidates = job.candidates.slice(processed);
          yield* db.query("Quota.evictionCheckpoint", (q) =>
            q
              .update(schema.quotaEviction)
              .set({
                removed,
                removedBytes,
                candidates,
                state: candidates.length ? "deleting" : "scanning",
                cursor: null,
              })
              .where(eq(schema.quotaEviction.projectId, job.projectId)),
          );
        });
        yield* run.pipe(
          Effect.ensuring(
            db
              .query("Quota.evictionRelease", (q) =>
                q
                  .update(schema.quotaEviction)
                  .set({ leaseUntil: 0 })
                  .where(eq(schema.quotaEviction.projectId, job.projectId)),
              )
              .pipe(Effect.orDie),
          ),
        );
      }).pipe(
        Effect.asVoid,
        Effect.mapError(() => new QuotaUnavailable()),
      ),
    };
  }),
);
