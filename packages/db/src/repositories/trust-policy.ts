import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Database } from "../database.ts";
import { trustPolicy } from "../schema/index.ts";

export type TrustPolicy = typeof trustPolicy.$inferSelect;

export type NewTrustPolicy = typeof trustPolicy.$inferInsert;

const trustPolicyRepo = Effect.gen(function* () {
  const database = yield* Database;

  return {
    find: (projectId: string, id: string) =>
      database.query("TrustPolicyRepo.find", (db) =>
        db
          .select()
          .from(trustPolicy)
          .where(and(eq(trustPolicy.projectId, projectId), eq(trustPolicy.id, id)))
          .get(),
      ),
    list: (projectId: string) =>
      database.query("TrustPolicyRepo.list", (db) =>
        db
          .select()
          .from(trustPolicy)
          .where(eq(trustPolicy.projectId, projectId))
          .orderBy(trustPolicy.id),
      ),
    create: (value: NewTrustPolicy) =>
      database.query("TrustPolicyRepo.create", (db) =>
        db.insert(trustPolicy).values(value).returning().get(),
      ),
  };
});

export class TrustPolicyRepo extends Context.Service<
  TrustPolicyRepo,
  Effect.Success<typeof trustPolicyRepo>
>()("@repo/db/TrustPolicyRepo") {}

export const TrustPolicyRepoLive = Layer.effect(TrustPolicyRepo, trustPolicyRepo);
