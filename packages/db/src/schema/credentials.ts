import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/**
 * Accepted OIDC token ids, for replay protection (STV-483). The primary key
 * makes "insert if not already present" atomic; expired rows may be reclaimed.
 */
export const oidcJti = sqliteTable(
  "oidc_jti",
  {
    issuer: text().notNull(),
    jti: text().notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.issuer, t.jti] }), index("oidc_jti_expiry").on(t.expiresAt)],
);

/** API-key epoch stamps and usage are separate from the plugin's mutable counters. */
export const cacheApiKey = sqliteTable("cache_api_key", {
  id: text().primaryKey(),
  orgId: text("org_id").notNull(),
  projectId: text("project_id").notNull(),
  orgEpoch: integer("org_epoch").notNull(),
  projectEpoch: integer("project_epoch").notNull(),
  lastUsedAt: integer("last_used_at"),
});

/** Envelope-encrypted artifact HMAC keys. No plaintext key material is stored in D1. */
export const artifactSigningKey = sqliteTable(
  "artifact_signing_key",
  {
    id: text().primaryKey(),
    orgId: text("org_id").notNull(),
    projectId: text("project_id").notNull(),
    envelope: text().notNull(),
    createdAt: integer("created_at").notNull(),
    retiredAt: integer("retired_at"),
  },
  (t) => [
    index("artifact_signing_project").on(t.projectId, t.createdAt),
    uniqueIndex("artifact_signing_current")
      .on(t.projectId)
      .where(sql`${t.retiredAt} is null`),
  ],
);
export const artifactSigningSettings = sqliteTable("artifact_signing_settings", {
  projectId: text("project_id").primaryKey(),
  required: integer({ mode: "boolean" }).notNull().default(false),
});
