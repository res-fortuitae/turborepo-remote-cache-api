import type { CoordinatorClient } from "@repo/coordinator/client";
import { type Database, schema } from "@repo/db";
import type { CanonicalOrigin } from "@repo/deploy-config";
import { and, eq, lt, desc } from "drizzle-orm";
import { Clock, Effect } from "effect";
import type { AnomalyAlerts } from "./alerts.ts";
import type { createAnomalyIncident } from "./record-incident.ts";
import { HOUR, type createAnomalySettings } from "./settings.ts";

export const createAnomalyTick = (
  db: typeof Database.Service,
  coordinator: typeof CoordinatorClient.Service,
  alerts: typeof AnomalyAlerts.Service,
  origin: typeof CanonicalOrigin.Service,
  config: ReturnType<typeof createAnomalySettings>["config"],
  incident: ReturnType<typeof createAnomalyIncident>,
) => {
  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis,
      hour = Math.floor(now / HOUR) * HOUR;
    const pending = yield* db.query("Anomaly.pending", (q) =>
      q
        .select()
        .from(schema.anomalyState)
        .where(eq(schema.anomalyState.revocationPending, true))
        .limit(100),
    );
    for (const state of pending) {
      yield* coordinator.revokeAll(`project:${state.projectId}`);
      yield* db.query("Anomaly.revocation.complete", (q) =>
        q
          .update(schema.anomalyState)
          .set({ revocationPending: false })
          .where(eq(schema.anomalyState.projectId, state.projectId)),
      );
    }
    const hours = yield* db.query("Anomaly.hours", (q) =>
      q
        .select()
        .from(schema.anomalyHour)
        .where(and(eq(schema.anomalyHour.checked, false), lt(schema.anomalyHour.hour, hour)))
        .orderBy(schema.anomalyHour.hour)
        .limit(100),
    );
    for (const row of hours) {
      const settings = yield* config(row.projectId);
      const baseline = yield* db.query("Anomaly.baseline", (q) =>
        q
          .select()
          .from(schema.anomalyHour)
          .where(
            and(
              eq(schema.anomalyHour.projectId, row.projectId),
              lt(schema.anomalyHour.hour, row.hour),
            ),
          )
          .orderBy(desc(schema.anomalyHour.hour))
          .limit(168),
      );
      const average = baseline.reduce((n, b) => n + b.writes, 0) / Math.max(1, baseline.length);
      if (
        baseline.length >= 3 &&
        row.writes >= settings.minHourlyWrites &&
        row.writes > average * settings.volumeMultiplier
      )
        yield* incident(
          row.orgId,
          row.projectId,
          "volume_spike",
          "Hourly writes exceeded the configured baseline multiplier",
        );
      if (row.exchanges >= 20 && row.denied / row.exchanges >= 0.5)
        yield* incident(
          row.orgId,
          row.projectId,
          "exchange_denials",
          "At least half of twenty or more exchanges were denied",
        );
      const ips = yield* db.query("Anomaly.ips", (q) =>
        q
          .select()
          .from(schema.anomalyIdentity)
          .where(
            and(
              eq(schema.anomalyIdentity.projectId, row.projectId),
              eq(schema.anomalyIdentity.kind, `ip:${row.hour}`),
            ),
          )
          .limit(settings.maxExchangeIPs + 1),
      );
      if (ips.length > settings.maxExchangeIPs)
        yield* incident(
          row.orgId,
          row.projectId,
          "exchange_ips",
          "Successful write exchanges from unusually many IP addresses",
        );
      yield* db.query("Anomaly.checked", (q) =>
        q
          .update(schema.anomalyHour)
          .set({ checked: true })
          .where(
            and(
              eq(schema.anomalyHour.projectId, row.projectId),
              eq(schema.anomalyHour.hour, row.hour),
            ),
          ),
      );
    }
    const incidents = yield* db.query("Anomaly.delivery", (q) =>
      q
        .select()
        .from(schema.anomalyIncident)
        .where(eq(schema.anomalyIncident.delivered, false))
        .limit(100),
    );
    for (const item of incidents) {
      const admins = yield* db.query("Anomaly.admins", (q) =>
        q
          .select({ id: schema.user.id, email: schema.user.email, role: schema.member.role })
          .from(schema.member)
          .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
          .where(eq(schema.member.organizationId, item.orgId)),
      );
      for (const admin of admins.filter((member) =>
        member.role.split(",").some((role) => ["owner", "admin"].includes(role.trim())),
      ))
        yield* alerts.notify({
          id: `${item.id}:${admin.id}`,
          userId: admin.id,
          to: admin.email,
          kind: "anomaly",
          detail: `${item.projectId}: ${item.detail}`,
          consoleURL: `${origin}/#audit`,
        });
      yield* db.query("Anomaly.delivered", (q) =>
        q
          .update(schema.anomalyIncident)
          .set({ delivered: true })
          .where(eq(schema.anomalyIncident.id, item.id)),
      );
    }
    yield* db.batch((q) => [
      q
        .delete(schema.anomalyHour)
        .where(
          and(
            eq(schema.anomalyHour.checked, true),
            lt(schema.anomalyHour.hour, now - 8 * 24 * HOUR),
          ),
        ),
      q
        .delete(schema.anomalyIdentity)
        .where(lt(schema.anomalyIdentity.lastSeenAt, now - 8 * 24 * HOUR)),
    ]);
  });
  return tick;
};
