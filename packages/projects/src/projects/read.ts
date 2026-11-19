import { BadRequest } from "@repo/api-spec";
import { schema } from "@repo/db";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { ProjectActor } from "./actor.ts";
import type { ProjectContext } from "./context.ts";

/** Project reads: single projects, paged lists and storage usage. */
export const readOperations = ({
  database,
  repo,
  limits,
  locate,
  requirePermission,
  policyFor,
  present,
}: ProjectContext) => ({
  get: Effect.fn("Projects.get")(function* (actor: ProjectActor, id: string) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "read", row.orgId, row.id);

    return present(row, yield* policyFor(row.orgId));
  }),
  /** Live totals from the upload-path ledger; reconciliation corrects drift daily. */
  storage: Effect.fn("Projects.storage")(function* (actor: ProjectActor, id: string) {
    const row = yield* locate(id);
    const [deletion] = yield* database.query("Projects.storageDeletion", (db) =>
      db.select().from(schema.projectDeletion).where(eq(schema.projectDeletion.projectId, row.id)),
    );

    // Authorization fails closed for projects being deleted; deletion progress
    // stays visible to members who can read every project in the org.
    if (deletion) yield* requirePermission(actor, "read", row.orgId);
    else yield* requirePermission(actor, "read", row.orgId, row.id);
    const scope = and(
      eq(schema.artifactUsage.orgId, row.orgId),
      eq(schema.artifactUsage.projectId, row.id),
    );
    const [[objects], [usage]] = yield* Effect.all([
      database.query("Projects.storageObjects", (db) =>
        db
          .select({
            count: sql<number>`count(*)`,
            lastUploadAt: sql<number | null>`max(${schema.artifactUsage.observedAt})`,
          })
          .from(schema.artifactUsage)
          .where(scope),
      ),
      database.query("Projects.storageBytes", (db) =>
        db
          .select()
          .from(schema.projectUsage)
          .where(
            and(
              eq(schema.projectUsage.orgId, row.orgId),
              eq(schema.projectUsage.projectId, row.id),
            ),
          ),
      ),
    ]);
    const policy = yield* policyFor(row.orgId);
    const iso = (value: number | null | undefined) =>
      value ? new Date(value).toISOString() : null;

    return {
      projectId: row.id,
      bytes: Math.max(0, usage?.bytes ?? 0),
      objects: objects?.count ?? 0,
      lastUploadAt: iso(objects?.lastUploadAt),
      reconciledAt: iso(usage?.reconciledAt),
      deletionRequestedAt: iso(deletion?.requestedAt),
      limits: {
        quotaBytes: policy.quotaBytes,
        maxRetentionDays: Math.min(limits.retentionDays, policy.retentionDays),
        maxArtifactBytes: Math.min(limits.maxArtifactBytes, policy.quotaBytes),
      },
    };
  }),
  list: Effect.fn("Projects.list")(function* (
    actor: ProjectActor,
    orgId: string,
    query: { readonly limit?: number; readonly cursor?: string } = {},
  ) {
    yield* requirePermission(actor, "read", orgId);
    const limit = query.limit ?? 50;

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      return yield* new BadRequest({ message: "Limit must be between 1 and 100" });

    if (query.cursor === "") return yield* new BadRequest({ message: "Cursor must be nonempty" });
    const rows = yield* repo.page(orgId, limit + 1, query.cursor);
    const page = rows.slice(0, limit);
    const policy = yield* policyFor(orgId);

    return {
      items: page.map((row) => present(row, policy)),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }),
});
