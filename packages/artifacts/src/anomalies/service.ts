import { AuditLog, type AuditInput } from "@repo/audit";
import { CoordinatorClient } from "@repo/coordinator/client";
import { Database, schema } from "@repo/db";
import { CanonicalOrigin } from "@repo/deploy-config";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { AnomalyAlerts } from "./alerts.ts";
import { createAnomalyIdentity } from "./identity.ts";
import { createAnomalyIncident } from "./record-incident.ts";
import { defaults, createAnomalySettings } from "./settings.ts";
import { createAnomalySignals } from "./signals.ts";
import { createAnomalyTick } from "./tick.ts";

const makeAnomalies = Effect.gen(function* () {
  const db = yield* Database,
    audit = yield* AuditLog,
    coordinator = yield* CoordinatorClient,
    alerts = yield* AnomalyAlerts,
    origin = yield* CanonicalOrigin;
  const { config, blocked } = createAnomalySettings(db);
  const incident = createAnomalyIncident(db, audit, coordinator, config);
  const identity = createAnomalyIdentity(db, incident);
  const { checkWrite, observe, write } = createAnomalySignals(
    db,
    { config, blocked },
    identity,
    incident,
  );
  const tick = createAnomalyTick(db, coordinator, alerts, origin, config, incident);
  const configure = (
    projectId: string,
    input: typeof defaults,
    event: AuditInput,
    resume: boolean,
  ) =>
    audit.commit(event, (q) => [
      q
        .insert(schema.anomalyConfig)
        .values({ projectId, ...input })
        .onConflictDoUpdate({ target: schema.anomalyConfig.projectId, set: input }),
      ...(resume
        ? [
            q
              .update(schema.anomalyState)
              .set({ readOnly: false })
              .where(
                and(
                  eq(schema.anomalyState.projectId, projectId),
                  eq(schema.anomalyState.revocationPending, false),
                ),
              ),
          ]
        : []),
    ]);
  return { config, blocked, checkWrite, observe, write, tick, configure };
});
export class Anomalies extends Context.Service<Anomalies, Effect.Success<typeof makeAnomalies>>()(
  "server/Anomalies",
) {}
export const AnomaliesLive = Layer.effect(Anomalies, makeAnomalies);
