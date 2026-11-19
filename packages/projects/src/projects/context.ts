import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  TrustPolicyRequest,
  type Project as ProjectResponse,
} from "@repo/api-spec";
import { AuditLog, type AuditInput, type AuditLogError } from "@repo/audit";
import { readInstancePolicy, requireManagementPasskeyProof } from "@repo/auth";
import { Authorization, type ProjectAction } from "@repo/authz";
import { Database, ProjectRepo, schema, type Project } from "@repo/db";
import { PolicyGuardrails, type PolicyGuardrailSettings } from "@repo/oidc";
import { AuthConfig, InstancePolicy, OidcAudience, tightenPolicy } from "@repo/deploy-config";
import { ProjectRetentionRules, artifactPrefix } from "../maintenance/storage.ts";
import { and, eq, ne } from "drizzle-orm";
import { Effect, Schema } from "effect";
import type { ProjectActor } from "./actor.ts";
import { ProjectLimits } from "./limits.ts";

const decodePolicy = Schema.decodeUnknownEffect(InstancePolicy);

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Adapter failures are unknown by definition.
const slugConflict = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;

  return (
    error.message.includes("UNIQUE constraint failed: project.org_id, project.slug") ||
    slugConflict(error.cause)
  );
};

/** Services and helpers shared by every project operation. */
export const projectContext = Effect.gen(function* () {
  const database = yield* Database;
  const repo = yield* ProjectRepo;
  const authorization = yield* Authorization;
  const audit = yield* AuditLog;
  const config = yield* AuthConfig;
  const limits = yield* ProjectLimits;
  const guardrails = yield* PolicyGuardrails;
  const audiences = yield* OidcAudience;
  const retentionRules = yield* Effect.serviceOption(ProjectRetentionRules);

  const syncRetention = (row: Project, policy: typeof InstancePolicy.Type) =>
    retentionRules._tag === "Some"
      ? retentionRules.value
          .sync(
            row.id,
            artifactPrefix(row.orgId, row.id),
            Math.min(
              row.retentionDays ?? limits.retentionDays,
              limits.retentionDays,
              policy.retentionDays,
            ),
          )
          .pipe(
            Effect.catch((error) =>
              Effect.logError("Native retention unavailable; using sweeper", error),
            ),
          )
      : Effect.void;

  const event = (
    actor: ProjectActor,
    orgId: string,
    action: string,
    projectId?: string,
  ): AuditInput => ({
    scope: "org",
    orgId,
    projectId,
    actor: { type: "user", id: actor.userId, display: actor.display },
    action: `project.${action}`,
    target: { type: projectId ? "project" : "organization", id: projectId ?? orgId },
    outcome: "allow",
    ip: actor.ip,
    userAgent: actor.userAgent,
    requestId: actor.requestId,
    metadata: {},
  });

  const requirePermission = Effect.fn("Projects.requirePermission")(function* (
    actor: ProjectActor,
    action: ProjectAction,
    orgId: string,
    projectId?: string,
  ) {
    yield* authorization.require(actor, action, { orgId, projectId }).pipe(
      Effect.catchTag("AuthzError", (error) =>
        Effect.gen(function* () {
          if (error.reason === "unavailable") return yield* error;

          return yield* new Forbidden({ message: error.message });
        }),
      ),
    );
  });

  const policyFor = Effect.fn("Projects.policy")(function* (orgId: string) {
    const instance = yield* database.query("Projects.instancePolicy", () =>
      readInstancePolicy(database.drizzle, config),
    );

    const [org] = yield* database.query("Projects.organizationPolicy", (db) =>
      db.select().from(schema.organizationPolicy).where(eq(schema.organizationPolicy.orgId, orgId)),
    );

    if (!org) return instance;
    const requested = yield* decodePolicy(org.settings);

    return yield* Effect.try(() => tightenPolicy(instance, requested));
  });

  const mutationPolicy = Effect.fn("Projects.mutationPolicy")(function* (
    actor: ProjectActor,
    orgId: string,
  ) {
    const policy = yield* policyFor(orgId);

    if (policy.requirePasskeyForAdmins) {
      yield* Effect.tryPromise({
        try: () =>
          requireManagementPasskeyProof(database.drizzle, policy, actor.sessionId, actor.userId),
        catch: () => new Forbidden({ message: "A fresh passkey check is required" }),
      });
    }

    return policy;
  });

  const guardrailSettings = (policy: typeof InstancePolicy.Type): PolicyGuardrailSettings => ({
    audiences,
    maxTokenTtlSeconds: policy.maxTokenTtlSeconds,
    allowedIssuers: policy.allowedOidcIssuers,
    requireBoundTokens: policy.requireBoundTokens,
    workflowRefs: policy.oidcWriteWorkflowRefs,
    environments: policy.oidcWriteEnvironments,
  });
  const checkTrustPolicy = (
    input: typeof TrustPolicyRequest.Type,
    policy: typeof InstancePolicy.Type,
  ) => {
    const report = guardrails.evaluate(input, guardrailSettings(policy));
    return report.errors.length > 0
      ? Effect.fail(
          new BadRequest({
            message: report.errors
              .map(
                (error) =>
                  `${error.code}${error.claim ? ` (${error.claim})` : ""}: ${error.message}`,
              )
              .join("; "),
          }),
        )
      : Effect.succeed(report);
  };

  const present = (row: Project, policy: typeof InstancePolicy.Type): ProjectResponse => ({
    ...row,
    retentionDays: Math.min(
      row.retentionDays ?? limits.retentionDays,
      limits.retentionDays,
      policy.retentionDays,
    ),
    maxArtifactBytes: Math.min(
      row.maxArtifactBytes ?? limits.maxArtifactBytes,
      limits.maxArtifactBytes,
      policy.quotaBytes,
    ),
    createdAt: new Date(row.createdAt).toISOString(),
    archivedAt: row.archivedAt === null ? null : new Date(row.archivedAt).toISOString(),
    firstHitAt: row.firstHitAt === null ? null : new Date(row.firstHitAt).toISOString(),
    lastSeenAt: row.lastSeenAt === null ? null : new Date(row.lastSeenAt).toISOString(),
  });

  const locate = Effect.fn("Projects.locate")(function* (id: string) {
    const row = yield* repo.locate(id);

    if (!row) return yield* new NotFound({ message: "Project not found" });

    return row;
  });

  const uniqueSlug = Effect.fn("Projects.uniqueSlug")(function* (
    orgId: string,
    slug: string,
    exceptId?: string,
  ) {
    const [existing] = yield* database.query("Projects.uniqueSlug", (db) =>
      db
        .select({ id: schema.project.id })
        .from(schema.project)
        .where(
          and(
            eq(schema.project.orgId, orgId),
            eq(schema.project.slug, slug),
            exceptId === undefined ? undefined : ne(schema.project.id, exceptId),
          ),
        )
        .limit(1),
    );

    if (existing)
      return yield* new Conflict({ message: "Project slug already exists in this organization" });
  });

  const commitMutation = (input: AuditInput, change: Parameters<typeof audit.commit>[1]) =>
    audit
      .commit(input, change)
      .pipe(
        Effect.catchTag("AuditLogError", (error): Effect.Effect<never, Conflict | AuditLogError> =>
          Effect.fail(
            slugConflict(error.cause)
              ? new Conflict({ message: "Project slug already exists in this organization" })
              : error,
          ),
        ),
      );

  return {
    database,
    repo,
    audit,
    limits,
    guardrails,
    syncRetention,
    event,
    requirePermission,
    policyFor,
    mutationPolicy,
    guardrailSettings,
    checkTrustPolicy,
    present,
    locate,
    uniqueSlug,
    commitMutation,
  };
});

export type ProjectContext = Effect.Success<typeof projectContext>;
