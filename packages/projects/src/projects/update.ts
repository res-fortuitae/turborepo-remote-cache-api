import { BadRequest, UpdateProjectRequest } from "@repo/api-spec";
import { schema, type Project } from "@repo/db";
import { and, eq } from "drizzle-orm";
import { Clock, Effect, Schema } from "effect";
import type { ProjectActor } from "./actor.ts";
import type { ProjectContext } from "./context.ts";

const decodeUpdate = Schema.decodeUnknownEffect(UpdateProjectRequest);

/** Project updates, archiving and deletion requests. */
export const updateOperations = ({
  audit,
  limits,
  event,
  locate,
  requirePermission,
  mutationPolicy,
  present,
  uniqueSlug,
  commitMutation,
  syncRetention,
}: ProjectContext) => ({
  update: Effect.fn("Projects.update")(function* (
    actor: ProjectActor,
    id: string,
    input: typeof UpdateProjectRequest.Type,
  ) {
    const before = yield* locate(id);
    yield* requirePermission(actor, "update", before.orgId, before.id);

    const decoded = yield* decodeUpdate(input).pipe(
      Effect.mapError(() => new BadRequest({ message: "Invalid project update" })),
    );

    if (Object.keys(decoded).length === 0)
      return yield* new BadRequest({ message: "At least one project field is required" });
    const policy = yield* mutationPolicy(actor, before.orgId);

    if (decoded.slug !== undefined) yield* uniqueSlug(before.orgId, decoded.slug, before.id);
    const now = yield* Clock.currentTimeMillis;
    const { archived, ...fields } = decoded;

    const changes: Partial<Project> = {
      ...fields,
      retentionDays: Math.min(
        fields.retentionDays ?? before.retentionDays ?? limits.retentionDays,
        limits.retentionDays,
        policy.retentionDays,
      ),
      maxArtifactBytes: Math.min(
        fields.maxArtifactBytes ?? before.maxArtifactBytes ?? limits.maxArtifactBytes,
        limits.maxArtifactBytes,
        policy.quotaBytes,
      ),
    };

    if (fields.name !== undefined) changes.name = fields.name.trim();

    if (archived !== undefined) changes.archivedAt = archived ? (before.archivedAt ?? now) : null;

    yield* commitMutation(
      event(
        actor,
        before.orgId,
        archived === undefined ? "update" : archived ? "archive" : "restore",
        id,
      ),
      (db) => [
        db
          .update(schema.project)
          .set(changes)
          .where(and(eq(schema.project.id, id), eq(schema.project.orgId, before.orgId))),
        db
          .insert(schema.projectRetention)
          .values({ projectId: id, scannedAt: 0 })
          .onConflictDoUpdate({
            target: schema.projectRetention.projectId,
            set: { scannedAt: 0, cursor: null },
          }),
      ],
    );

    const updated = yield* locate(id);
    yield* syncRetention(updated, policy);

    return present(updated, policy);
  }),
  delete: Effect.fn("Projects.delete")(function* (
    actor: ProjectActor,
    id: string,
    confirmation: string,
  ) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "delete", row.orgId, id);
    yield* mutationPolicy(actor, row.orgId);

    if (confirmation !== id)
      return yield* new BadRequest({ message: "Confirm deletion with the project ID" });
    const now = yield* Clock.currentTimeMillis;
    yield* audit.commit(event(actor, row.orgId, "delete.requested", id), (db) => [
      db
        .insert(schema.projectDeletion)
        .values({ projectId: id, orgId: row.orgId, requestedAt: now })
        .onConflictDoNothing(),
      db.update(schema.project).set({ archivedAt: now }).where(eq(schema.project.id, id)),
      db
        .update(schema.trustPolicy)
        .set({ enabled: false })
        .where(eq(schema.trustPolicy.projectId, id)),
    ]);
  }),
});
