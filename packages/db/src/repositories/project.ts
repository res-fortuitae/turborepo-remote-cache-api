import { and, eq, gt } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Database } from "../database.ts";
import { project } from "../schema/index.ts";

export type Project = typeof project.$inferSelect;

export type NewProject = typeof project.$inferInsert;

const projectRepo = Effect.gen(function* () {
  const database = yield* Database;

  return {
    /** Internal routing lookup only. The caller must authorize the returned org. */
    locate: (id: string) =>
      database.query("ProjectRepo.locate", (db) =>
        db.select().from(project).where(eq(project.id, id)).get(),
      ),
    page: (orgId: string, limit: number, cursor?: string) =>
      database.query("ProjectRepo.page", (db) =>
        db
          .select()
          .from(project)
          .where(
            and(
              eq(project.orgId, orgId),
              cursor === undefined ? undefined : gt(project.id, cursor),
            ),
          )
          .orderBy(project.id)
          .limit(limit),
      ),
    find: (orgId: string, id: string) =>
      database.query("ProjectRepo.find", (db) =>
        db
          .select()
          .from(project)
          .where(and(eq(project.orgId, orgId), eq(project.id, id)))
          .get(),
      ),
    list: (orgId: string) =>
      database.query("ProjectRepo.list", (db) =>
        db.select().from(project).where(eq(project.orgId, orgId)).orderBy(project.id),
      ),
    create: (value: NewProject) =>
      database.query("ProjectRepo.create", (db) =>
        db.insert(project).values(value).returning().get(),
      ),
  };
});

export class ProjectRepo extends Context.Service<ProjectRepo, Effect.Success<typeof projectRepo>>()(
  "@repo/db/ProjectRepo",
) {}

export const ProjectRepoLive = Layer.effect(ProjectRepo, projectRepo);
