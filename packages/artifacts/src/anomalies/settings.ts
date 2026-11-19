import { type Database, schema } from "@repo/db";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

export const HOUR = 3_600_000;
export const defaults = {
  enabled: true,
  readOnlyOnAlert: false,
  revokeOnAlert: false,
  minHourlyWrites: 100,
  volumeMultiplier: 5,
  maxExchangeIPs: 20,
};

export const createAnomalySettings = (db: typeof Database.Service) => {
  const config = (projectId: string) =>
    db
      .query("Anomaly.config", (q) =>
        q.select().from(schema.anomalyConfig).where(eq(schema.anomalyConfig.projectId, projectId)),
      )
      .pipe(Effect.map((rows) => rows[0] ?? { projectId, ...defaults }));
  const blocked = (projectId: string) =>
    db
      .query("Anomaly.fence", (q) =>
        q.select().from(schema.anomalyState).where(eq(schema.anomalyState.projectId, projectId)),
      )
      .pipe(
        Effect.map((rows) => rows[0]?.readOnly === true || rows[0]?.revocationPending === true),
      );
  return { config, blocked };
};
