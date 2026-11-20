import { PolicyGuardrailsLive } from "@repo/oidc";
import { ProjectRepoLive, InstanceSettingsRepoLive } from "@repo/db";
import { ProjectsLive } from "@repo/projects";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";

/** Project management, guarded by the OIDC policy guardrails. */
export const makeProjectsLayer = ({
  authConfig,
  databaseLayer,
  limitsLayer,
  auditLayer,
  authorizationLayer,
}: Pick<
  StorageDependencies,
  "authConfig" | "databaseLayer" | "limitsLayer" | "auditLayer" | "authorizationLayer"
>) =>
  ProjectsLive.pipe(
    Layer.provide(PolicyGuardrailsLive),
    Layer.provide(
      Layer.mergeAll(
        ProjectRepoLive,
        InstanceSettingsRepoLive,
        authorizationLayer,
        auditLayer,
        authConfig,
        limitsLayer,
      ),
    ),
    Layer.provide(databaseLayer),
  );
