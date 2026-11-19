import { type Database, schema } from "@repo/db";
import { Clock, Effect } from "effect";
import { and, eq, gt, sql } from "drizzle-orm";
import { QuotaUnavailable } from "./errors.ts";
import { dayOf, quotaLeaseMillis, type QuotaScope } from "./model.ts";

export const createQuotaLedger = (db: typeof Database.Service) => ({
  renew: (id: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* db.query("Quota.renew", (q) =>
        q
          .update(schema.quotaReservation)
          .set({ expiresAt: now + quotaLeaseMillis })
          .where(
            and(eq(schema.quotaReservation.id, id), gt(schema.quotaReservation.expiresAt, now)),
          )
          .returning({ id: schema.quotaReservation.id }),
      );
      if (!rows.length) return yield* new QuotaUnavailable();
    }).pipe(Effect.mapError(() => new QuotaUnavailable())),
  release: (id: string) =>
    db
      .query("Quota.release", (q) =>
        q.delete(schema.quotaReservation).where(eq(schema.quotaReservation.id, id)),
      )
      .pipe(
        Effect.asVoid,
        Effect.mapError(() => new QuotaUnavailable()),
      ),
  finish: (id: string, actualBytes: number) =>
    Effect.gen(function* () {
      const [reservation] = yield* db.query("Quota.finishReservation", (q) =>
        q.select().from(schema.quotaReservation).where(eq(schema.quotaReservation.id, id)),
      );
      if (!reservation) return yield* new QuotaUnavailable();
      const { orgId, projectId, hash } = reservation;
      if (
        actualBytes > reservation.transferBytes ||
        !Number.isSafeInteger(actualBytes) ||
        actualBytes < 0
      )
        return yield* new QuotaUnavailable();
      const now = yield* Clock.currentTimeMillis;
      if (reservation.expiresAt <= now) return yield* new QuotaUnavailable();
      const day = dayOf(now);
      // Ledger and reservation release share a D1 transaction. Accounting observers are idempotent.
      yield* db.batch((q) => [
        q.insert(schema.projectUsage).values({ orgId, projectId, bytes: 0 }).onConflictDoNothing(),
        q
          .update(schema.projectUsage)
          .set({
            bytes: sql`max(0, bytes + ${actualBytes} - coalesce((select bytes from artifact_usage where project_id = ${projectId} and hash = ${hash}), 0))`,
          })
          .where(
            and(eq(schema.projectUsage.orgId, orgId), eq(schema.projectUsage.projectId, projectId)),
          ),
        q
          .insert(schema.artifactUsage)
          .values({ orgId, projectId, hash, bytes: actualBytes, observedAt: Date.now() })
          .onConflictDoUpdate({
            target: [
              schema.artifactUsage.orgId,
              schema.artifactUsage.projectId,
              schema.artifactUsage.hash,
            ],
            set: { bytes: actualBytes, observedAt: Date.now() },
          }),
        q
          .insert(schema.quotaUsage)
          .values({ orgId, projectId, day, requests: 1, bandwidthBytes: actualBytes })
          .onConflictDoUpdate({
            target: [schema.quotaUsage.orgId, schema.quotaUsage.projectId, schema.quotaUsage.day],
            set: {
              requests: sql`${schema.quotaUsage.requests} + 1`,
              bandwidthBytes: sql`${schema.quotaUsage.bandwidthBytes} + ${actualBytes}`,
            },
          }),
        q.delete(schema.quotaReservation).where(eq(schema.quotaReservation.id, id)),
      ]);
    }).pipe(Effect.mapError(() => new QuotaUnavailable())),
  observe: (scope: QuotaScope, bytes: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis,
        day = dayOf(now);
      yield* db.query("Quota.observe", (q) =>
        q
          .insert(schema.quotaUsage)
          .values({ ...scope, day, requests: 1, bandwidthBytes: Math.max(0, bytes) })
          .onConflictDoUpdate({
            target: [schema.quotaUsage.orgId, schema.quotaUsage.projectId, schema.quotaUsage.day],
            set: {
              requests: sql`${schema.quotaUsage.requests} + 1`,
              bandwidthBytes: sql`${schema.quotaUsage.bandwidthBytes} + ${Math.max(0, bytes)}`,
            },
          }),
      );
    }).pipe(Effect.mapError(() => new QuotaUnavailable())),
});
