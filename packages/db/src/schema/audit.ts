import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { JsonObject } from "./json.ts";

/**
 * Event payload validation and hash-chain semantics belong to @repo/audit.
 * `(chain, sequence)` is unique, so two writers can't both extend a chain from
 * the same head: the loser's batch fails and it retries (STV-482).
 */
export const auditEvent = sqliteTable(
  "audit_event",
  {
    id: text().primaryKey(),
    ts: integer().notNull(),
    schemaVersion: integer("schema_version").notNull(),
    orgId: text("org_id"),
    projectId: text("project_id"),
    payload: text({ mode: "json" }).$type<JsonObject>().notNull(),
    prevHash: text("prev_hash"),
    hash: text(),
    exportedAt: integer("exported_at"),
    exportError: text("export_error"),
    chain: text(),
    sequence: integer(),
  },
  (t) => [
    index("audit_event_outbox").on(t.exportedAt, t.ts, t.id),
    index("audit_event_org_time").on(t.orgId, t.ts, t.id),
    index("audit_event_time").on(t.ts, t.id),
    uniqueIndex("audit_event_chain").on(t.chain, t.sequence),
  ],
);

/** Mutable delivery state; immutable intent and resolution events live in audit_event. */
export const authAuditIntent = sqliteTable(
  "auth_audit_intent",
  {
    id: text().primaryKey(),
    createdAt: integer("created_at").notNull(),
    model: text().notNull(),
    targetId: text("target_id").notNull(),
    operation: text().notNull(),
    fields: text({ mode: "json" }).$type<string[]>().notNull(),
    digest: text(),
    event: text().notNull(),
  },
  (t) => [index("auth_audit_intent_pending").on(t.createdAt)],
);

/** Exactly one terminal event per Better Auth intent, including overlapping cron runs. */
export const authAuditResolution = sqliteTable("auth_audit_resolution", {
  id: text().primaryKey(),
});
