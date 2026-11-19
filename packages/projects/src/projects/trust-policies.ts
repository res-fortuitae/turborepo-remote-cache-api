import { BadRequest, NotFound, TrustPolicyRequest, TestTrustPoliciesRequest } from "@repo/api-spec";
import { schema, type TrustPolicy } from "@repo/db";
import { and, eq, sql } from "drizzle-orm";
import { Clock, Effect, Schema } from "effect";
import type { ProjectActor } from "./actor.ts";
import type { ProjectContext } from "./context.ts";

const decodeTrustPolicy = Schema.decodeUnknownEffect(TrustPolicyRequest);

const presentTrustPolicy = (row: TrustPolicy) => ({
  ...row.body,
  id: row.id,
  projectId: row.projectId,
  provider: row.provider,
  enabled: row.enabled,
  createdBy: row.createdBy,
  createdAt: new Date(row.createdAt).toISOString(),
});

/** OIDC trust policies attached to a project, checked against the effective guardrails. */
export const trustPolicyOperations = ({
  database,
  audit,
  guardrails,
  event,
  locate,
  requirePermission,
  policyFor,
  mutationPolicy,
  guardrailSettings,
  checkTrustPolicy,
}: ProjectContext) => {
  const policyProject = Effect.fn("Projects.policyProject")(function* (
    actor: ProjectActor,
    id: string,
  ) {
    const row = yield* locate(id);
    yield* requirePermission(actor, "grant", row.orgId, id);

    return row;
  });

  const findTrustPolicy = Effect.fn("Projects.findTrustPolicy")(function* (
    id: string,
    policyId: string,
  ) {
    const row = yield* database.query("Projects.findTrustPolicy", (db) =>
      db
        .select()
        .from(schema.trustPolicy)
        .where(and(eq(schema.trustPolicy.projectId, id), eq(schema.trustPolicy.id, policyId)))
        .get(),
    );

    if (!row) return yield* new NotFound({ message: "Trust policy not found" });

    return row;
  });

  return {
    listTrustPolicies: Effect.fn("Projects.listTrustPolicies")(function* (
      actor: ProjectActor,
      id: string,
    ) {
      const project = yield* policyProject(actor, id);

      const rows = yield* database.query("Projects.listTrustPolicies", (db) =>
        db
          .select()
          .from(schema.trustPolicy)
          .where(eq(schema.trustPolicy.projectId, id))
          .orderBy(schema.trustPolicy.id),
      );

      const policy = yield* policyFor(project.orgId);
      return rows.map((row) => ({
        ...presentTrustPolicy(row),
        ...guardrails.evaluate(
          { ...row.body, provider: row.provider, enabled: row.enabled },
          guardrailSettings(policy),
        ),
      }));
    }),
    testTrustPolicies: Effect.fn("Projects.testTrustPolicies")(function* (
      actor: ProjectActor,
      id: string,
      input: typeof TestTrustPoliciesRequest.Type,
    ) {
      const project = yield* policyProject(actor, id);
      const decoded = yield* Schema.decodeUnknownEffect(TestTrustPoliciesRequest)(input).pipe(
        Effect.mapError(() => new BadRequest({ message: "Invalid sample claims" })),
      );
      const policy = yield* policyFor(project.orgId);
      const rows = yield* database.query("Projects.testTrustPolicies", (db) =>
        db.select().from(schema.trustPolicy).where(eq(schema.trustPolicy.projectId, id)),
      );
      return guardrails.test(project, rows, decoded.claims, guardrailSettings(policy));
    }),
    saveTrustPolicy: Effect.fn("Projects.saveTrustPolicy")(function* (
      actor: ProjectActor,
      id: string,
      input: typeof TrustPolicyRequest.Type,
      policyId?: string,
    ) {
      const project = yield* policyProject(actor, id);
      const policy = yield* mutationPolicy(actor, project.orgId);

      const decoded = yield* decodeTrustPolicy(input).pipe(
        Effect.mapError(() => new BadRequest({ message: "Invalid trust policy" })),
      );

      const report = yield* checkTrustPolicy(decoded, policy);
      const before = policyId === undefined ? undefined : yield* findTrustPolicy(id, policyId);
      const { provider, enabled, ...body } = decoded;

      const row: TrustPolicy = {
        id: before?.id ?? crypto.randomUUID(),
        projectId: id,
        provider,
        enabled,
        createdBy: before?.createdBy ?? actor.userId,
        createdAt: before?.createdAt ?? (yield* Clock.currentTimeMillis),
        body: {
          ...body,
          claims: Object.fromEntries(
            Object.entries(body.claims).map(([key, values]) => [key, [...values]]),
          ),
          refPatterns: body.refPatterns === undefined ? undefined : [...body.refPatterns],
        },
      };

      yield* audit
        .commit(
          {
            ...event(
              actor,
              project.orgId,
              before ? "trust_policy.update" : "trust_policy.create",
              id,
            ),
            metadata: {
              policyId: row.id,
              warningCodes: report.warnings.map((warning) => warning.code),
              allowUntrustedWrites: body.allowUntrustedWrites === true,
            },
          },
          (db) => [
            before
              ? db
                  .update(schema.trustPolicy)
                  .set({ provider, enabled, body: row.body })
                  .where(
                    and(eq(schema.trustPolicy.projectId, id), eq(schema.trustPolicy.id, row.id)),
                  )
              : db.insert(schema.trustPolicy).values(row),
            // D1 batch is transactional. Abort it (including the audit insert) if
            // a concurrent deletion made the update a no-op.
            ...(before
              ? [
                  db.run(
                    sql`select case when changes() = 0 then json('trust_policy_missing') else 1 end`,
                  ),
                ]
              : []),
          ],
        )
        .pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (before) yield* findTrustPolicy(id, before.id);
              return yield* Effect.fail(error);
            }),
          ),
        );

      return { ...presentTrustPolicy(row), ...report };
    }),
    deleteTrustPolicy: Effect.fn("Projects.deleteTrustPolicy")(function* (
      actor: ProjectActor,
      id: string,
      policyId: string,
    ) {
      const project = yield* policyProject(actor, id);
      yield* mutationPolicy(actor, project.orgId);
      yield* findTrustPolicy(id, policyId);
      yield* audit.commit(
        { ...event(actor, project.orgId, "trust_policy.delete", id), metadata: { policyId } },
        (db) => [
          db
            .delete(schema.trustPolicy)
            .where(and(eq(schema.trustPolicy.projectId, id), eq(schema.trustPolicy.id, policyId))),
        ],
      );
    }),
  };
};
