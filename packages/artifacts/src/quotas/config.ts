import { type Database, schema } from "@repo/db";
import { Effect } from "effect";
import { eq } from "drizzle-orm";
import { base, type QuotaDefaults, type QuotaScope } from "./model.ts";

export const createQuotaConfig = (
  db: typeof Database.Service,
  defaults: typeof QuotaDefaults.Service,
) => {
  const config = (scope: QuotaScope) =>
    Effect.gen(function* () {
      const rows = yield* db.query("Quota.config", (q) =>
        q.select().from(schema.quotaConfig).where(eq(schema.quotaConfig.orgId, scope.orgId)),
      );
      const fallback = yield* defaults.storageBytes(scope.orgId);
      const org = rows.find((row) => row.projectId === "") ?? { ...base, storageBytes: fallback };
      const project = rows.find((row) => row.projectId === scope.projectId) ?? base;
      return {
        ceilingBytes: fallback,
        org: { ...org, storageBytes: Math.min(org.storageBytes ?? fallback, fallback) },
        project: { ...project, storageBytes: Math.min(project.storageBytes ?? fallback, fallback) },
      };
    });
  return config;
};
