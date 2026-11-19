import { type Database, schema } from "@repo/db";
import type { ExchangeIdentity } from "@repo/credentials";
import { and, eq, lt, desc, sql } from "drizzle-orm";
import { Clock, Effect } from "effect";
import type { createAnomalyIdentity } from "./identity.ts";
import type { createAnomalyIncident } from "./record-incident.ts";
import { HOUR, type createAnomalySettings } from "./settings.ts";

export const createAnomalySignals = (
  db: typeof Database.Service,
  { config, blocked }: ReturnType<typeof createAnomalySettings>,
  identity: ReturnType<typeof createAnomalyIdentity>,
  incident: ReturnType<typeof createAnomalyIncident>,
) => {
  const checkWrite = Effect.fn("Anomalies.checkWrite")(function* (
    orgId: string,
    projectId: string,
    values: ExchangeIdentity,
  ) {
    if ((yield* config(projectId)).enabled) yield* identity(orgId, projectId, values);
    return yield* blocked(projectId);
  });
  const observe = Effect.fn("Anomalies.observe")(function* (
    orgId: string,
    projectId: string,
    allowed: boolean,
    ip: string,
    trustedWrite: boolean,
  ) {
    if (!(yield* config(projectId)).enabled) return;
    const now = yield* Clock.currentTimeMillis,
      hour = Math.floor(now / HOUR) * HOUR;
    yield* db.query("Anomaly.exchange", (q) =>
      q
        .insert(schema.anomalyHour)
        .values({ orgId, projectId, hour, exchanges: 1, denied: allowed ? 0 : 1 })
        .onConflictDoUpdate({
          target: [schema.anomalyHour.projectId, schema.anomalyHour.hour],
          set: {
            exchanges: sql`${schema.anomalyHour.exchanges} + 1`,
            denied: sql`${schema.anomalyHour.denied} + ${allowed ? 0 : 1}`,
          },
        }),
    );
    // IP cardinality is measured only after a successful write-policy match; denied requests cannot poison the baseline.
    if (trustedWrite && ip) {
      const digest = yield* Effect.promise(async () =>
        Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip))),
        )
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(""),
      );
      yield* identity(orgId, projectId, { [`ip:${hour}`]: digest });
    }
  });
  const write = Effect.fn("Anomalies.write")(function* (
    orgId: string,
    projectId: string,
    hash: string,
    bytes: number,
    signed: boolean,
    values: ExchangeIdentity,
  ) {
    if (!(yield* config(projectId)).enabled) return;
    yield* identity(orgId, projectId, values);
    const now = yield* Clock.currentTimeMillis,
      hour = Math.floor(now / HOUR) * HOUR;
    const [previous] = yield* db.query("Anomaly.overwrite", (q) =>
      q
        .select({ id: schema.artifactOperation.id })
        .from(schema.artifactOperation)
        .where(
          and(
            eq(schema.artifactOperation.projectId, projectId),
            eq(schema.artifactOperation.hash, hash),
            eq(schema.artifactOperation.status, 202),
          ),
        )
        .limit(1),
    );
    if (previous)
      yield* incident(
        orgId,
        projectId,
        "overwrite",
        "An existing content-addressed hash was uploaded again",
      );
    // First week establishes expected signing and hours, then deviations become signals.
    const history = yield* db.query("Anomaly.history", (q) =>
      q
        .select()
        .from(schema.anomalyHour)
        .where(and(eq(schema.anomalyHour.projectId, projectId), lt(schema.anomalyHour.hour, hour)))
        .orderBy(desc(schema.anomalyHour.hour))
        .limit(168),
    );
    if (
      !signed &&
      history.reduce((sum, row) => sum + row.signed, 0) >= 20 &&
      history.every((row) => row.unsigned === 0)
    )
      yield* incident(
        orgId,
        projectId,
        "unsigned",
        "Unsigned upload on a project with an established signing baseline",
      );
    if (
      history.filter((row) => row.writes > 0).length >= 24 &&
      !history.some(
        (row) =>
          row.writes > 0 && new Date(row.hour).getUTCHours() === new Date(hour).getUTCHours(),
      )
    )
      yield* incident(
        orgId,
        projectId,
        "unusual_hour",
        "Write outside established UTC activity hours",
      );
    yield* db.query("Anomaly.write", (q) =>
      q
        .insert(schema.anomalyHour)
        .values({
          orgId,
          projectId,
          hour,
          writes: 1,
          bytes,
          signed: signed ? 1 : 0,
          unsigned: signed ? 0 : 1,
        })
        .onConflictDoUpdate({
          target: [schema.anomalyHour.projectId, schema.anomalyHour.hour],
          set: {
            writes: sql`${schema.anomalyHour.writes} + 1`,
            bytes: sql`${schema.anomalyHour.bytes} + ${bytes}`,
            signed: sql`${schema.anomalyHour.signed} + ${signed ? 1 : 0}`,
            unsigned: sql`${schema.anomalyHour.unsigned} + ${signed ? 0 : 1}`,
          },
        }),
    );
  });
  return { checkWrite, observe, write };
};
