import type { AuditLog } from "@repo/audit";
import type { CoordinatorClient } from "@repo/coordinator/client";
import { type Database, schema } from "@repo/db";
import { eq, sql } from "drizzle-orm";
import { Clock, Effect } from "effect";
import { HOUR, type createAnomalySettings } from "./settings.ts";

export const createAnomalyIncident = (
  db: typeof Database.Service,
  audit: typeof AuditLog.Service,
  coordinator: typeof CoordinatorClient.Service,
  config: ReturnType<typeof createAnomalySettings>["config"],
) => {
  const incident = Effect.fn("Anomalies.incident")(function* (
    orgId: string,
    projectId: string,
    code: string,
    detail: string,
  ) {
    const settings = yield* config(projectId);
    if (!settings.enabled) return;
    const now = yield* Clock.currentTimeMillis;
    // One incident per signal/project/hour. The audit transaction serializes concurrent inserts.
    const id = `anomaly:${projectId}:${Math.floor(now / HOUR)}:${code}`;
    const [existing] = yield* db.query("Anomaly.deduplicate", (q) =>
      q.select().from(schema.anomalyIncident).where(eq(schema.anomalyIncident.id, id)),
    );
    if (existing) return;
    yield* audit.commit(
      {
        scope: "org",
        orgId,
        projectId,
        actor: { type: "system", id: "anomaly-detector", display: "Anomaly detector" },
        action: "security.anomaly",
        target: { type: "project", id: projectId },
        outcome: "allow",
        ip: "",
        userAgent: "",
        requestId: id,
        metadata: { code, detail },
        reason: code,
      },
      (q) => [
        q
          .insert(schema.anomalyIncident)
          .values({ id, orgId, projectId, code, detail, createdAt: now })
          .onConflictDoNothing(),
        q
          .insert(schema.anomalyState)
          .values({
            projectId,
            orgId,
            readOnly: settings.readOnlyOnAlert,
            revocationPending: settings.revokeOnAlert,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schema.anomalyState.projectId,
            set: {
              readOnly: sql`${schema.anomalyState.readOnly} OR ${Number(settings.readOnlyOnAlert)}`,
              revocationPending: sql`${schema.anomalyState.revocationPending} OR ${Number(settings.revokeOnAlert)}`,
              updatedAt: now,
            },
          }),
      ],
    );
    if (settings.revokeOnAlert) {
      yield* coordinator.revokeAll(`project:${projectId}`);
      yield* db.query("Anomaly.revoked", (q) =>
        q
          .update(schema.anomalyState)
          .set({ revocationPending: false })
          .where(eq(schema.anomalyState.projectId, projectId)),
      );
    }
  });
  return incident;
};
