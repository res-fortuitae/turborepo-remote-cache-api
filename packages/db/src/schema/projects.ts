import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const project = sqliteTable(
  "project",
  {
    id: text().primaryKey(),
    orgId: text("org_id").notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    description: text(),
    retentionDays: integer("retention_days"),
    maxArtifactBytes: integer("max_artifact_bytes"),
    createdAt: integer("created_at").notNull(),
    archivedAt: integer("archived_at"),
    firstHitAt: integer("first_hit_at"),
    lastSeenAt: integer("last_seen_at"),
  },
  (t) => [uniqueIndex("project_org_slug").on(t.orgId, t.slug)],
);

export const projectGrant = sqliteTable(
  "project_grant",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    principalType: text("principal_type", { enum: ["user", "team"] }).notNull(),
    principalId: text("principal_id").notNull(),
    role: text({ enum: ["project:admin", "cache:write", "cache:read"] }).notNull(),
    grantedBy: text("granted_by").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.principalType, t.principalId] }),
    check("grant_principal_type", sql`${t.principalType} in ('user', 'team')`),
    check("grant_role", sql`${t.role} in ('project:admin', 'cache:write', 'cache:read')`),
  ],
);

export interface TrustPolicyBody {
  issuer: string;
  claims: Record<string, string[]>;
  label?: string;
  scope: "read" | "read write";
  ttlSeconds: number;
  refPatterns?: string[];
  requireBoundTokens?: boolean;
  allowUntrustedWrites?: boolean;
}

export const trustPolicy = sqliteTable(
  "trust_policy",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    provider: text({
      enum: [
        "github",
        "gitlab",
        "circleci",
        "buildkite",
        "bitbucket",
        "vercel",
        "aws-eks",
        "google",
        "azure",
        "custom",
      ],
    }).notNull(),
    enabled: integer({ mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull().default(0),
    body: text({ mode: "json" }).$type<TrustPolicyBody>().notNull(),
  },
  (t) => [index("trust_policy_project").on(t.projectId)],
);

/** Tombstones permanently invalidate credentials, even after cleanup completes. */
export const projectDeletion = sqliteTable(
  "project_deletion",
  {
    projectId: text("project_id").primaryKey(),
    orgId: text("org_id").notNull(),
    requestedAt: integer("requested_at").notNull(),
    cursor: text(),
    completedAt: integer("completed_at"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("project_deletion_pending").on(t.completedAt, t.requestedAt)],
);

/** Persisted cursors make per-prefix retention bounded across cron invocations. */
export const projectRetention = sqliteTable("project_retention", {
  projectId: text("project_id").primaryKey(),
  cursor: text(),
  scannedAt: integer("scanned_at").notNull().default(0),
});
