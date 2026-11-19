import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Explicit, short-lived access; never implies permanent organization membership. */
export const orgElevation = sqliteTable("org_elevation", {
  id: text().primaryKey(),
  userId: text("user_id").notNull(),
  sessionId: text("session_id").notNull(),
  orgId: text("org_id").notNull(),
  reason: text().notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const orgLifecycle = sqliteTable("org_lifecycle", {
  orgId: text("org_id").primaryKey(),
  archivedAt: integer("archived_at"),
});

/** Durable fallback for transactional alerts when mail delivery is unavailable. */
export const notification = sqliteTable(
  "notification",
  {
    id: text().primaryKey(),
    userId: text("user_id").notNull(),
    kind: text().notNull(),
    detail: text().notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("notification_user_kind_created_at").on(t.userId, t.kind, t.createdAt),
    index("notification_created_at").on(t.createdAt),
  ],
);

export const invitationClaim = sqliteTable("invitation_claim", {
  invitationId: text("invitation_id").primaryKey(),
  nonce: text().notNull(),
});
export const invitationWindow = sqliteTable("invitation_window", {
  key: text().primaryKey(),
  count: integer().notNull(),
});

export const passkeyProof = sqliteTable("passkey_proof", {
  sessionId: text("session_id").primaryKey(),
  userId: text("user_id").notNull(),
  verifiedAt: integer("verified_at").notNull(),
});
