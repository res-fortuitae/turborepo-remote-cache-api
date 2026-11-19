import type { TrustPolicy } from "@repo/db";
import { Context, Layer } from "effect";
import type { JWTPayload } from "jose";
import { matcher } from "../trust-policy-matcher.ts";
import { evaluate } from "./evaluate.ts";
import { type PolicyGuardrailSettings, valid } from "./settings.ts";

const service = {
  evaluate,
  /** Simulation only: this never verifies tokens, consumes replay IDs or grants credentials. */
  test: (
    project: Parameters<typeof matcher.match>[0],
    policies: readonly TrustPolicy[],
    claims: JWTPayload,
    settings: PolicyGuardrailSettings,
  ) => {
    const reports = policies
      .filter((policy) => policy.projectId === project.id)
      .map((policy) => {
        const report = evaluate(
          { ...policy.body, provider: policy.provider, enabled: policy.enabled },
          settings,
        );

        const decision = matcher.match(project, [{ ...policy, enabled: true }], claims);

        const failedClaims = decision.matched
          ? []
          : (decision.closest?.failedClaims ?? ["project"]);

        const keys = valid({ ...policy.body, provider: policy.provider, enabled: policy.enabled })
          ? [
              "iss",
              ...Object.keys(policy.body.claims),
              ...(policy.body.refPatterns === undefined ? [] : ["refPatterns"]),
            ]
          : ["invalid-policy"];

        return {
          policyId: policy.id,
          enabled: policy.enabled,
          ...report,
          failedClaims,
          checks: [...new Set([...keys, ...failedClaims])].map((claim) => ({
            claim,
            matched: !failedClaims.includes(claim),
            message: failedClaims.includes(claim)
              ? "Rule did not match sample claims"
              : "Rule matched sample claims",
          })),
        };
      });

    const safe = policies.filter((policy) =>
      reports.some((report) => report.policyId === policy.id && report.errors.length === 0),
    );

    const decision = matcher.match(project, safe, claims);

    return {
      simulation: true as const,
      matched: decision.matched,
      policyIds: decision.matched ? decision.policyIds : [],
      ...(decision.matched
        ? {
            scope: decision.scope,
            ttlSeconds: decision.ttlSeconds,
            requireBoundTokens: decision.requireBoundTokens,
          }
        : {}),
      policies: reports,
    };
  },
};

export class PolicyGuardrails extends Context.Service<PolicyGuardrails, typeof service>()(
  "@repo/oidc/PolicyGuardrails",
) {}

export const PolicyGuardrailsLive = Layer.succeed(PolicyGuardrails, service);
export const PolicyGuardrailsTest = PolicyGuardrailsLive;
