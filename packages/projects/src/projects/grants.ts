import { BadRequest, GrantRequest } from "@repo/api-spec";
import { schema } from "@repo/db";
import { and, eq } from "drizzle-orm";
import { Clock, Effect, Schema } from "effect";
import type { ProjectActor } from "./actor.ts";
import type { ProjectContext } from "./context.ts";

const decodeProjectPermissions = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ project: Schema.optional(Schema.Array(Schema.String)) })),
);

const decodeGrant = Schema.decodeUnknownEffect(GrantRequest);

/** Project grants and the organization directory used to choose grant principals. */
export const grantOperations = ({
  database,
  audit,
  event,
  locate,
  requirePermission,
  mutationPolicy,
}: ProjectContext) => ({
  accessDirectory: Effect.fn("Projects.accessDirectory")(function* (
    actor: ProjectActor,
    id: string,
  ) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "grant", row.orgId, id);
    const members = yield* database.query("Projects.directoryMembers", (db) =>
      db
        .select({
          member: schema.member,
          user: {
            id: schema.user.id,
            name: schema.user.name,
            email: schema.user.email,
            image: schema.user.image,
          },
        })
        .from(schema.member)
        .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
        .where(eq(schema.member.organizationId, row.orgId)),
    );
    const groups = yield* database.query("Projects.directoryTeams", (db) =>
      db.select().from(schema.team).where(eq(schema.team.organizationId, row.orgId)),
    );
    const groupMembers = yield* database.query("Projects.directoryTeamMembers", (db) =>
      db
        .select({
          id: schema.teamMember.id,
          teamId: schema.teamMember.teamId,
          userId: schema.teamMember.userId,
        })
        .from(schema.teamMember)
        .innerJoin(schema.team, eq(schema.teamMember.teamId, schema.team.id))
        .where(eq(schema.team.organizationId, row.orgId)),
    );
    const roles = yield* database.query("Projects.directoryRoles", (db) =>
      db
        .select()
        .from(schema.organizationRole)
        .where(eq(schema.organizationRole.organizationId, row.orgId)),
    );
    return {
      members: members.map(({ member, user }) => ({
        ...member,
        createdAt: member.createdAt.toISOString(),
        user,
      })),
      groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        createdAt: group.createdAt.toISOString(),
      })),
      groupMembers,
      // The access explainer needs project permissions, not the rest of the role catalog.
      roles: roles.map((role) => ({
        id: role.id,
        role: role.role,
        permission: { project: decodeProjectPermissions(role.permission).project ?? [] },
      })),
    };
  }),
  listGrants: Effect.fn("Projects.listGrants")(function* (actor: ProjectActor, id: string) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "grant", row.orgId, id);

    const rows = yield* database.query("Projects.listGrants", (db) =>
      db
        .select()
        .from(schema.projectGrant)
        .where(eq(schema.projectGrant.projectId, id))
        .orderBy(schema.projectGrant.principalType, schema.projectGrant.principalId),
    );

    return rows.map((grant) => ({
      ...grant,
      createdAt: new Date(grant.createdAt).toISOString(),
    }));
  }),
  addGrant: Effect.fn("Projects.addGrant")(function* (
    actor: ProjectActor,
    id: string,
    input: typeof GrantRequest.Type,
  ) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "grant", row.orgId, id);
    yield* mutationPolicy(actor, row.orgId);

    const grant = yield* decodeGrant(input).pipe(
      Effect.mapError(() => new BadRequest({ message: "Invalid grant" })),
    );

    const eligible =
      grant.principalType === "user"
        ? yield* database.query("Projects.grantMember", (db) =>
            db
              .select()
              .from(schema.member)
              .where(
                and(
                  eq(schema.member.organizationId, row.orgId),
                  eq(schema.member.userId, grant.principalId),
                ),
              ),
          )
        : yield* database.query("Projects.grantTeam", (db) =>
            db
              .select()
              .from(schema.team)
              .where(
                and(
                  eq(schema.team.organizationId, row.orgId),
                  eq(schema.team.id, grant.principalId),
                ),
              ),
          );

    if (eligible.length === 0)
      return yield* new BadRequest({
        message: "Grant principal must belong to the project's organization",
      });

    const value = {
      ...grant,
      projectId: id,
      grantedBy: actor.userId,
      createdAt: yield* Clock.currentTimeMillis,
    };

    yield* audit.commit(
      {
        ...event(actor, row.orgId, "grant.add", id),
        metadata: {
          principalType: grant.principalType,
          principalId: grant.principalId,
          role: grant.role,
        },
      },
      (db) => [
        db
          .insert(schema.projectGrant)
          .values(value)
          .onConflictDoUpdate({
            target: [
              schema.projectGrant.projectId,
              schema.projectGrant.principalType,
              schema.projectGrant.principalId,
            ],
            set: { role: value.role, grantedBy: value.grantedBy, createdAt: value.createdAt },
          }),
      ],
    );

    return { ...value, createdAt: new Date(value.createdAt).toISOString() };
  }),
  removeGrant: Effect.fn("Projects.removeGrant")(function* (
    actor: ProjectActor,
    id: string,
    principalType: "user" | "team",
    principalId: string,
  ) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "grant", row.orgId, id);
    yield* mutationPolicy(actor, row.orgId);
    yield* audit.commit(
      {
        ...event(actor, row.orgId, "grant.remove", id),
        metadata: { principalType, principalId },
      },
      (db) => [
        db
          .delete(schema.projectGrant)
          .where(
            and(
              eq(schema.projectGrant.projectId, id),
              eq(schema.projectGrant.principalType, principalType),
              eq(schema.projectGrant.principalId, principalId),
            ),
          ),
      ],
    );
  }),
});
