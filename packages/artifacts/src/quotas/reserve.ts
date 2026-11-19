import { type Database, schema } from "@repo/db";
import { Clock, Effect } from "effect";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { createQuotaConfig } from "./config.ts";
import { QuotaBusy, QuotaExceeded, QuotaUnavailable } from "./errors.ts";
import { dayOf, quotaLeaseMillis, type QuotaScope } from "./model.ts";
import type { createQuotaSchedule, createQuotaStatus } from "./status.ts";

export const createQuotaReserve = (
  db: typeof Database.Service,
  config: ReturnType<typeof createQuotaConfig>,
  status: ReturnType<typeof createQuotaStatus>,
  schedule: ReturnType<typeof createQuotaSchedule>,
) => {
  const reserve = (scope: QuotaScope, hash: string, size: number, lifetime = quotaLeaseMillis) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(size) || size < 0) return yield* new QuotaExceeded();
      const now = yield* Clock.currentTimeMillis,
        settings = yield* config(scope),
        id = crypto.randomUUID();
      const [existing] = yield* db.query("Quota.oldSize", (q) =>
        q
          .select()
          .from(schema.artifactUsage)
          .where(
            and(
              eq(schema.artifactUsage.orgId, scope.orgId),
              eq(schema.artifactUsage.projectId, scope.projectId),
              eq(schema.artifactUsage.hash, hash),
            ),
          ),
      );
      const delta = Math.max(0, size - (existing?.bytes ?? 0));
      const deltaSql = sql`max(0, ${size} - coalesce((select bytes from artifact_usage where org_id = ${scope.orgId} and project_id = ${scope.projectId} and hash = ${hash}), 0))`;
      const accepted = yield* db.batch((q) => [
        q.delete(schema.quotaReservation).where(lte(schema.quotaReservation.expiresAt, now)),
        q
          .insert(schema.quotaReservation)
          .select(
            q
              .select({
                id: sql<string>`${id}`.as("id"),
                orgId: sql<string>`${scope.orgId}`.as("org_id"),
                projectId: sql<string>`${scope.projectId}`.as("project_id"),
                hash: sql<string>`${hash}`.as("hash"),
                bytes: sql<number>`${deltaSql}`.as("bytes"),
                transferBytes: sql<number>`${size}`.as("transfer_bytes"),
                expiresAt: sql<number>`${now + lifetime}`.as("expires_at"),
              })
              .from(schema.project)
              .where(
                and(
                  eq(schema.project.id, scope.projectId),
                  eq(schema.project.orgId, scope.orgId),
                  sql`not exists (select 1 from quota_eviction where project_id = ${scope.projectId} and state != 'complete')`,
                  sql`not exists (select 1 from quota_reservation where project_id = ${scope.projectId} and hash = ${hash})`,
                  sql`coalesce((select bytes from project_usage where org_id = ${scope.orgId} and project_id = ${scope.projectId}), 0) + coalesce((select sum(bytes) from quota_reservation where project_id = ${scope.projectId}), 0) + ${deltaSql} <= ${settings.project.storageBytes}`,
                  sql`coalesce((select sum(bytes) from project_usage where org_id = ${scope.orgId}), 0) + coalesce((select sum(bytes) from quota_reservation where org_id = ${scope.orgId}), 0) + ${deltaSql} <= ${settings.org.storageBytes}`,
                  sql`coalesce((select bytes from project_usage where project_id = ${scope.projectId}), 0) <= ${settings.project.storageBytes}`,
                  sql`coalesce((select sum(bytes) from project_usage where org_id = ${scope.orgId}), 0) <= ${settings.org.storageBytes}`,
                  ...([settings.org, settings.project] as const).flatMap((limit, index) => {
                    const project = index === 1 ? sql`and project_id = ${scope.projectId}` : sql``;
                    return [
                      limit.bandwidthBytes === null
                        ? undefined
                        : sql`coalesce((select sum(bandwidth_bytes) from quota_usage where org_id = ${scope.orgId} and day = ${dayOf(now)} ${project}), 0) + coalesce((select sum(transfer_bytes) from quota_reservation where org_id = ${scope.orgId} ${project}), 0) + ${size} <= ${limit.bandwidthBytes}`,
                      limit.requests === null
                        ? undefined
                        : sql`coalesce((select sum(requests) from quota_usage where org_id = ${scope.orgId} and day = ${dayOf(now)} ${project}), 0) + (select count(*) from quota_reservation where org_id = ${scope.orgId} ${project}) < ${limit.requests}`,
                    ];
                  }),
                ),
              ),
          )
          .returning({ id: schema.quotaReservation.id }),
      ]);
      if (!accepted[1]?.length) {
        const [busy] = yield* db.query("Quota.busy", (q) =>
          q
            .select()
            .from(schema.quotaReservation)
            .where(
              and(
                eq(schema.quotaReservation.projectId, scope.projectId),
                eq(schema.quotaReservation.hash, hash),
                gt(schema.quotaReservation.expiresAt, now),
              ),
            ),
        );
        if (busy) return yield* new QuotaBusy();
        const current = yield* status(scope);
        if (
          current.org.usage.storageBytes + delta > current.org.limits.storageBytes ||
          current.project.usage.storageBytes + delta > current.project.limits.storageBytes
        )
          yield* schedule(scope);
        const exhausted = [current.org, current.project].some(
          ({ usage, limits }) =>
            usage.storageBytes + usage.reservedBytes + delta > limits.storageBytes ||
            (limits.bandwidthBytes !== null &&
              usage.bandwidthBytes + usage.reservedTransferBytes + size > limits.bandwidthBytes) ||
            (limits.requests !== null &&
              usage.requests + usage.reservedRequests + 1 > limits.requests),
        );
        return yield* exhausted ? new QuotaExceeded() : new QuotaBusy();
      }
      return id;
    }).pipe(
      Effect.mapError((error) =>
        error instanceof QuotaExceeded || error instanceof QuotaBusy
          ? error
          : new QuotaUnavailable(),
      ),
    );
  return reserve;
};
