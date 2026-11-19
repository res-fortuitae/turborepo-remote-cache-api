import { type Database, schema } from "@repo/db";
import { Clock, Effect } from "effect";
import { eq } from "drizzle-orm";
import { QuotaUnavailable } from "./errors.ts";
import { dayOf, type QuotaScope } from "./model.ts";
import type { createQuotaStatus } from "./status.ts";

export const createQuotaNotify = (
  db: typeof Database.Service,
  status: ReturnType<typeof createQuotaStatus>,
) => {
  const notify = (scope: QuotaScope) =>
    Effect.gen(function* () {
      const current = yield* status(scope),
        now = yield* Clock.currentTimeMillis;
      const members = yield* db.query("Quota.admins", (q) =>
        q.select().from(schema.member).where(eq(schema.member.organizationId, scope.orgId)),
      );
      for (const [kind, value] of [
        ["org", current.org],
        ["project", current.project],
      ] as const)
        for (const metric of ["storageBytes", "bandwidthBytes", "requests"] as const) {
          const limit = value.limits[metric];
          if (!limit) continue;
          const threshold =
            value.usage[metric] >= limit ? 100 : value.usage[metric] >= limit * 0.8 ? 80 : 0;
          if (!threshold) continue;
          for (const member of members.filter((member) =>
            member.role.split(",").some((role) => ["owner", "admin"].includes(role.trim())),
          ))
            yield* db.query("Quota.notify", (q) =>
              q
                .insert(schema.notification)
                .values({
                  id: `quota:${dayOf(now)}:${scope.orgId}:${kind === "project" ? scope.projectId : "org"}:${metric}:${threshold}:${member.userId}`,
                  userId: member.userId,
                  kind: "quota",
                  detail: `${kind} ${kind === "project" ? scope.projectId : scope.orgId}: ${metric} reached ${threshold}% (${value.usage[metric]} / ${limit}).`,
                  createdAt: now,
                })
                .onConflictDoNothing(),
            );
        }
    }).pipe(Effect.mapError(() => new QuotaUnavailable()));
  return notify;
};
