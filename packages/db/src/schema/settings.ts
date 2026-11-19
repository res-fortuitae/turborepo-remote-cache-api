import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import type { JsonObject } from "./json.ts";

/** Singleton settings are versioned by the owning deployment/config domain. */
export const instanceSettings = sqliteTable(
  "instance_settings",
  {
    id: integer().primaryKey().default(1),
    schemaVersion: integer("schema_version").notNull(),
    settings: text({ mode: "json" }).$type<JsonObject>().notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [check("instance_settings_singleton", sql`${t.id} = 1`)],
);

export const organizationPolicy = sqliteTable("organization_policy", {
  orgId: text("org_id").primaryKey(),
  settings: text({ mode: "json" }).$type<JsonObject>().notNull(),
  updatedAt: integer("updated_at").notNull(),
});
