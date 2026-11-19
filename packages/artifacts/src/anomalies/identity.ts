import { type Database, schema } from "@repo/db";
import type { ExchangeIdentity } from "@repo/credentials";
import { and, eq, sql } from "drizzle-orm";
import { Clock, Effect } from "effect";
import type { createAnomalyIncident } from "./record-incident.ts";

export const createAnomalyIdentity = (
  db: typeof Database.Service,
  incident: ReturnType<typeof createAnomalyIncident>,
) => {
  const identity = Effect.fn("Anomalies.identity")(function* (
    orgId: string,
    projectId: string,
    values: ExchangeIdentity | Readonly<Record<string, string | undefined>>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    for (const [kind, value] of Object.entries(values)) {
      if (
        !value ||
        value.length > 128 ||
        (!kind.startsWith("ip:") &&
          !["provider", "repositoryId", "ref", "jobWorkflowRef"].includes(kind))
      )
        continue;
      const prior = yield* db.query("Anomaly.identity", (q) =>
        q
          .select()
          .from(schema.anomalyIdentity)
          .where(
            and(
              eq(schema.anomalyIdentity.projectId, projectId),
              eq(schema.anomalyIdentity.kind, kind),
            ),
          )
          .limit(200),
      );
      if (!kind.startsWith("ip:") && !prior.some((row) => row.value === value) && prior.length > 0)
        yield* incident(
          orgId,
          projectId,
          `first_${kind}`,
          `Previously unseen ${kind} on a verified write identity`,
        );
      if (prior.length >= 200 && !prior.some((row) => row.value === value)) continue;
      yield* db.query("Anomaly.identity.upsert", (q) =>
        q
          .insert(schema.anomalyIdentity)
          .values({ projectId, kind, value, firstSeenAt: now, lastSeenAt: now })
          .onConflictDoUpdate({
            target: [
              schema.anomalyIdentity.projectId,
              schema.anomalyIdentity.kind,
              schema.anomalyIdentity.value,
            ],
            set: { lastSeenAt: now, samples: sql`${schema.anomalyIdentity.samples} + 1` },
          }),
      );
    }
  });
  return identity;
};
