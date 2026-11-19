import { and, eq, inArray, or } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Database } from "../database.ts";
import { member, team, teamMember, project, projectGrant } from "../schema/index.ts";

export type Grant = typeof projectGrant.$inferSelect;

export type NewGrant = typeof projectGrant.$inferInsert;

const grantRepo = Effect.gen(function* () {
  const database = yield* Database;

  return {
    resolve: (orgId: string, projectId: string, userId: string) =>
      Effect.gen(function* () {
        const [membership] = yield* database.query("GrantRepo.membership", (db) =>
          db
            .select()
            .from(member)
            .where(and(eq(member.organizationId, orgId), eq(member.userId, userId))),
        );

        if (!membership) return null;

        const [owned] = yield* database.query("GrantRepo.project", (db) =>
          db
            .select()
            .from(project)
            .where(and(eq(project.orgId, orgId), eq(project.id, projectId))),
        );

        if (!owned) return null;

        if (membership.role.split(",").some((role) => ["owner", "admin"].includes(role.trim())))
          return "project:admin" as const;

        const roles = yield* database.query("GrantRepo.resolve", (db) =>
          db
            .select({ role: projectGrant.role })
            .from(projectGrant)
            .where(
              and(
                eq(projectGrant.projectId, projectId),
                or(
                  and(eq(projectGrant.principalType, "user"), eq(projectGrant.principalId, userId)),
                  and(
                    eq(projectGrant.principalType, "team"),
                    inArray(
                      projectGrant.principalId,
                      db
                        .select({ id: team.id })
                        .from(team)
                        .innerJoin(teamMember, eq(teamMember.teamId, team.id))
                        .where(and(eq(team.organizationId, orgId), eq(teamMember.userId, userId))),
                    ),
                  ),
                ),
              ),
            ),
        );

        const rank = { "cache:read": 1, "cache:write": 2, "project:admin": 3 };

        return roles.reduce<Grant["role"] | null>(
          (best, row) => (best === null || rank[row.role] > rank[best] ? row.role : best),
          null,
        );
      }),
    list: (projectId: string) =>
      database.query("GrantRepo.list", (db) =>
        db
          .select()
          .from(projectGrant)
          .where(eq(projectGrant.projectId, projectId))
          .orderBy(projectGrant.principalType, projectGrant.principalId),
      ),
    create: (value: NewGrant) =>
      database.query("GrantRepo.create", (db) =>
        db.insert(projectGrant).values(value).returning().get(),
      ),
    remove: (projectId: string, principalType: Grant["principalType"], principalId: string) =>
      database.query("GrantRepo.remove", (db) =>
        db
          .delete(projectGrant)
          .where(
            and(
              eq(projectGrant.projectId, projectId),
              eq(projectGrant.principalType, principalType),
              eq(projectGrant.principalId, principalId),
            ),
          )
          .returning(),
      ),
  };
});

export class GrantRepo extends Context.Service<GrantRepo, Effect.Success<typeof grantRepo>>()(
  "@repo/db/GrantRepo",
) {}

export const GrantRepoLive = Layer.effect(GrantRepo, grantRepo);
