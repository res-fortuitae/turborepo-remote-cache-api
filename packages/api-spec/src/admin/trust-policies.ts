import * as Schema from "effect/Schema";
import { CacheScope, CiProvider, Id, PositiveInteger, Timestamp } from "../common.ts";

const PolicyIssuer = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (value: string) => {
      try {
        const url = new URL(value);

        return (
          url.protocol === "https:" &&
          !url.search &&
          !url.hash &&
          !url.username &&
          !url.password &&
          !value.includes("?") &&
          !value.includes("#")
        );
      } catch {
        return false;
      }
    },
    { message: "Issuer must be HTTPS without credentials, query or fragment" },
  ),
);

const ClaimValues = Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1));

const PolicyClaims = Schema.Record(Schema.NonEmptyString, ClaimValues).check(
  Schema.makeFilter(
    (claims: Record<string, readonly string[]>) =>
      Object.hasOwn(claims, "aud") && (claims.aud?.length ?? 0) > 0,
    { message: "An audience claim rule is required" },
  ),
);

export const TrustPolicyBody = Schema.Struct({
  issuer: PolicyIssuer,
  claims: PolicyClaims,
  label: Schema.optional(Schema.String),
  scope: CacheScope,
  ttlSeconds: PositiveInteger.check(Schema.isLessThanOrEqualTo(3600)),
  refPatterns: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  requireBoundTokens: Schema.optional(Schema.Boolean),
  allowUntrustedWrites: Schema.optional(Schema.Boolean),
});

export const TrustPolicyRequest = Schema.Struct({
  provider: CiProvider,
  enabled: Schema.Boolean,
  ...TrustPolicyBody.fields,
});

export const PolicyFinding = Schema.Struct({
  code: Schema.String,
  claim: Schema.optional(Schema.String),
  message: Schema.String,
});
export const PolicyGuardrailReport = Schema.Struct({
  errors: Schema.Array(PolicyFinding),
  warnings: Schema.Array(PolicyFinding),
});
export const TestTrustPoliciesRequest = Schema.Struct({
  claims: Schema.Record(Schema.String, Schema.Json),
});
export const TestTrustPoliciesResponse = Schema.Struct({
  simulation: Schema.Literal(true),
  matched: Schema.Boolean,
  policyIds: Schema.Array(Id),
  scope: Schema.optional(CacheScope),
  ttlSeconds: Schema.optional(PositiveInteger),
  requireBoundTokens: Schema.optional(Schema.Boolean),
  policies: Schema.Array(
    Schema.Struct({
      policyId: Id,
      enabled: Schema.Boolean,
      failedClaims: Schema.Array(Schema.String),
      checks: Schema.Array(
        Schema.Struct({ claim: Schema.String, matched: Schema.Boolean, message: Schema.String }),
      ),
      ...PolicyGuardrailReport.fields,
    }),
  ),
});

export const TrustPolicy = Schema.Struct({
  ...TrustPolicyRequest.fields,
  ...PolicyGuardrailReport.fields,
  id: Id,
  projectId: Id,
  createdBy: Id,
  createdAt: Timestamp,
});

export const TrustPolicyList = Schema.Array(TrustPolicy);

export type TrustPolicy = typeof TrustPolicy.Type;
