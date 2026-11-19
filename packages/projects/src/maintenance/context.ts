import { AuthorizationCeilings } from "@repo/authz";
import { AuditLog } from "@repo/audit";
import { Database, InstanceSettingsRepo } from "@repo/db";
import { Effect } from "effect";
import { ProjectLimits } from "../projects/limits.ts";
import { ProjectRetentionRules, ProjectStorage } from "./storage.ts";

/** Services shared by every maintenance step. */
export const maintenanceContext = Effect.gen(function* () {
  const database = yield* Database;
  const storage = yield* ProjectStorage;
  const audit = yield* AuditLog;
  const settings = yield* InstanceSettingsRepo;
  const limits = yield* ProjectLimits;
  const ceilings = yield* AuthorizationCeilings;
  const rules = yield* Effect.serviceOption(ProjectRetentionRules);

  return { database, storage, audit, settings, limits, ceilings, rules };
});

export type MaintenanceContext = Effect.Success<typeof maintenanceContext>;
