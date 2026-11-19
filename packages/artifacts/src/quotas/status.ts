import { type Database, schema } from "@repo/db";
import { Clock, Effect } from "effect";
import { and, eq, gt } from "drizzle-orm";
import type { createQuotaConfig } from "./config.ts";
import { dayOf, type QuotaScope, type QuotaSettings } from "./model.ts";

type QuotaConfig = ReturnType<typeof createQuotaConfig>;

export const createQuotaStatus = (db: typeof Database.Service, config: QuotaConfig) => {
  const status = (scope: QuotaScope) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis,
        settings = yield* config(scope);
      const [storage, usage, reservations, jobs] = yield* Effect.all([
        db.query("Quota.storage", (q) =>
          q.select().from(schema.projectUsage).where(eq(schema.projectUsage.orgId, scope.orgId)),
        ),
        db.query("Quota.usage", (q) =>
          q
            .select()
            .from(schema.quotaUsage)
            .where(
              and(eq(schema.quotaUsage.orgId, scope.orgId), eq(schema.quotaUsage.day, dayOf(now))),
            ),
        ),
        db.query("Quota.reserved", (q) =>
          q
            .select()
            .from(schema.quotaReservation)
            .where(
              and(
                eq(schema.quotaReservation.orgId, scope.orgId),
                gt(schema.quotaReservation.expiresAt, now),
              ),
            ),
        ),
        db.query("Quota.job", (q) =>
          q
            .select()
            .from(schema.quotaEviction)
            .where(eq(schema.quotaEviction.projectId, scope.projectId)),
        ),
      ]);
      const measure = (projectOnly: boolean) => ({
        storageBytes: storage
          .filter((row) => !projectOnly || row.projectId === scope.projectId)
          .reduce((sum, row) => sum + row.bytes, 0),
        bandwidthBytes: usage
          .filter((row) => !projectOnly || row.projectId === scope.projectId)
          .reduce((sum, row) => sum + row.bandwidthBytes, 0),
        requests: usage
          .filter((row) => !projectOnly || row.projectId === scope.projectId)
          .reduce((sum, row) => sum + row.requests, 0),
        reservedRequests: reservations.filter(
          (row) => !projectOnly || row.projectId === scope.projectId,
        ).length,
        reservedTransferBytes: reservations
          .filter((row) => !projectOnly || row.projectId === scope.projectId)
          .reduce((sum, row) => sum + row.transferBytes, 0),
        reservedBytes: reservations
          .filter((row) => !projectOnly || row.projectId === scope.projectId)
          .reduce((sum, row) => sum + row.bytes, 0),
      });
      const org = measure(false),
        project = measure(true);
      const exceeded = (usage: typeof org, limits: QuotaSettings) =>
        usage.storageBytes + usage.reservedBytes > limits.storageBytes! ||
        (limits.bandwidthBytes !== null &&
          usage.bandwidthBytes + usage.reservedTransferBytes > limits.bandwidthBytes) ||
        (limits.requests !== null && usage.requests + usage.reservedRequests > limits.requests);
      return {
        org: { usage: org, limits: settings.org },
        project: { usage: project, limits: settings.project },
        overLimit: exceeded(org, settings.org) || exceeded(project, settings.project),
        eviction: jobs[0]
          ? {
              id: jobs[0].id,
              state: jobs[0].state,
              removed: jobs[0].removed,
              removedBytes: jobs[0].removedBytes,
            }
          : null,
        day: new Date(dayOf(now)).toISOString(),
      };
    });
  return status;
};

export const createQuotaSchedule = (db: typeof Database.Service, config: QuotaConfig) => {
  const schedule = (scope: QuotaScope) =>
    Effect.gen(function* () {
      const settings = yield* config(scope);
      if (settings.project.onQuotaExceeded !== "evict-oldest") return;
      const now = yield* Clock.currentTimeMillis;
      yield* db.query("Quota.schedule", (q) =>
        q
          .insert(schema.quotaEviction)
          .values({
            ...scope,
            id: crypto.randomUUID(),
            state: "scanning",
            startedAt: now,
            candidates: [],
          })
          .onConflictDoUpdate({
            target: schema.quotaEviction.projectId,
            set: {
              id: crypto.randomUUID(),
              state: "scanning",
              startedAt: now,
              candidates: [],
              cursor: null,
              removed: 0,
              removedBytes: 0,
            },
            where: eq(schema.quotaEviction.state, "complete"),
          }),
      );
    });
  return schedule;
};
