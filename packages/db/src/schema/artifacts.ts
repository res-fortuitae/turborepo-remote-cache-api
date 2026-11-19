import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Durable incident-response scans and bounded deletion checkpoints. */
export const artifactPurgeJob = sqliteTable(
  "artifact_purge_job",
  {
    id: text().primaryKey(),
    projectId: text("project_id").notNull(),
    state: text().notNull(),
    leaseUntil: integer("lease_until").notNull().default(0),
    data: text().notNull(),
  },
  (t) => [index("artifact_purge_job_state").on(t.state)],
);

/** Upload provenance stays queryable before the full M7 analytics sink is enabled. */
export const artifactOperation = sqliteTable(
  "artifact_operation",
  {
    status: integer().notNull().default(202),
    id: text().primaryKey(),
    orgId: text("org_id").notNull(),
    projectId: text("project_id").notNull(),
    hash: text().notNull(),
    createdAt: integer("created_at").notNull(),
    provenance: text({ mode: "json" }).$type<Readonly<Record<string, string>>>().notNull(),
  },
  (t) => [
    index("artifact_operation_project_hash").on(t.projectId, t.hash, t.status),
    index("artifact_operation_created_at").on(t.createdAt),
  ],
);
