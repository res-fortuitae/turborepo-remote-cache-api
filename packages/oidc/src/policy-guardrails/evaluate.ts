import type { TrustPolicyRequest, PolicyGuardrailReport } from "@repo/api-spec";
import { providerProfile } from "../provider-profiles.ts";
import {
  type Finding,
  immutableClaims,
  isPublicIssuer,
  type PolicyGuardrailSettings,
  valid,
} from "./settings.ts";
import { evaluateWrite } from "./write-checks.ts";

export const evaluate = (
  policy: typeof TrustPolicyRequest.Type,
  settings: PolicyGuardrailSettings,
): typeof PolicyGuardrailReport.Type => {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];

  const error = (code: string, message: string, claim?: string) =>
    errors.push({ code, message, claim });

  const warn = (code: string, message: string, claim?: string) =>
    warnings.push({ code, message, claim });

  if (!valid(policy)) {
    error("invalid_policy", "Policy does not satisfy the trust policy contract");

    return { errors, warnings };
  }

  const claims = policy.claims;
  const profile = providerProfile(policy.issuer);
  const ids =
    immutableClaims[policy.provider] ??
    (profile?.provider === policy.provider
      ? profile.immutableClaims
      : policy.provider === "custom"
        ? ["sub"]
        : undefined);

  if (
    profile?.provider !== policy.provider &&
    !["github", "vercel", "custom"].includes(policy.provider)
  )
    error("provider_issuer_mismatch", "Provider must use its registered issuer profile", "iss");

  if (
    policy.provider === "custom" &&
    (profile !== undefined ||
      /^https:\/\/(?:token\.actions\.githubusercontent\.com|oidc\.vercel\.com)(?:\/|$)/.test(
        policy.issuer,
      ))
  )
    error(
      "provider_issuer_mismatch",
      "Built-in issuers must use their own immutable identity profile",
      "iss",
    );

  if (policy.provider === "custom" && !isPublicIssuer(policy.issuer))
    error(
      "unsafe_issuer",
      "Custom issuer must be a public HTTPS name; keys must be pinned by the operator",
      "iss",
    );

  if (
    policy.provider === "azure" &&
    profile?.immutableClaims.includes("tid") &&
    !claims.oid?.length &&
    !claims.sub?.length
  )
    error(
      "immutable_identity_required",
      "Entra policy requires oid or sub in addition to tid",
      "oid",
    );

  if (!ids)
    error(
      "unsupported_provider",
      "This provider needs an immutable identity profile before policies can be saved",
    );

  for (const claim of ids ?? []) {
    if (!Object.hasOwn(claims, claim) || !claims[claim]?.length)
      error("immutable_identity_required", "An immutable identity rule is required", claim);
    else if (
      (policy.provider === "github" || policy.provider === "gitlab") &&
      !claims[claim]?.every((value) => /^[0-9]+$/.test(value))
    )
      error("invalid_immutable_identity", "Identity IDs must be numeric", claim);
  }

  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

  for (const [claim, values] of Object.entries(claims)) {
    if (
      ((policy.provider === "circleci" && claim === "oidc.circleci.com/project-id") ||
        (policy.provider === "buildkite" && ["organization_id", "pipeline_id"].includes(claim)) ||
        (policy.provider === "azure" && ["tid", "oid"].includes(claim))) &&
      !values.every((value) => uuid.test(value))
    )
      error("invalid_immutable_identity", "Identity IDs must be UUIDs", claim);

    if (
      policy.provider === "bitbucket" &&
      ["workspaceUuid", "repositoryUuid"].includes(claim) &&
      !values.every(
        (value) => value.startsWith("{") && value.endsWith("}") && uuid.test(value.slice(1, -1)),
      )
    )
      error(
        "invalid_immutable_identity",
        "Bitbucket identity IDs must be brace-wrapped UUIDs",
        claim,
      );

    if (
      policy.provider === "google" &&
      claim === "sub" &&
      !values.every((value) => /^[0-9]+$/.test(value))
    )
      error("invalid_immutable_identity", "Google subject must be the immutable numeric ID", claim);

    if (
      profile?.immutableClaims.includes("sub") &&
      ["aws-eks", "azure"].includes(policy.provider) &&
      claim === "sub" &&
      !values.every((value) =>
        /^system:serviceaccount:[a-z0-9][a-z0-9.-]*:[a-z0-9][a-z0-9.-]*$/.test(value),
      )
    )
      error(
        "invalid_immutable_identity",
        "Cluster identity must name an exact namespace and service account",
        claim,
      );
  }

  if (!settings.allowedIssuers.includes(policy.issuer))
    error("issuer_disallowed", "Issuer is not allowed by effective instance policy", "iss");

  if (
    policy.provider === "github" &&
    !/^https:\/\/token\.actions\.githubusercontent\.com(?:\/[a-z0-9-]+)?$/.test(policy.issuer)
  )
    error("provider_issuer_mismatch", "GitHub policies must use a GitHub Actions issuer", "iss");

  if (
    policy.provider === "vercel" &&
    !/^https:\/\/oidc\.vercel\.com(?:\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)?$/.test(policy.issuer)
  )
    error("provider_issuer_mismatch", "Vercel policies must use a Vercel issuer", "iss");

  if (/[?*]/.test(policy.issuer))
    error("wildcard_forbidden", "Issuer patterns are forbidden", "iss");

  for (const [claim, values] of Object.entries(claims)) {
    if (values.some((value) => /[?*]/.test(value)))
      error("wildcard_forbidden", "Claim patterns belong only in refPatterns", claim);
  }

  if (!claims.aud?.every((value) => settings.audiences.includes(value)))
    error("audience_mismatch", "Every audience must be a configured API audience", "aud");

  if (policy.ttlSeconds > settings.maxTokenTtlSeconds)
    error("ttl_exceeds_maximum", "TTL exceeds the effective token ceiling");
  else if (policy.ttlSeconds >= settings.maxTokenTtlSeconds * 0.8)
    warn("ttl_near_maximum", "TTL is at least 80% of the effective maximum");

  if (settings.requireBoundTokens && !policy.requireBoundTokens)
    error("bound_tokens_required", "Effective policy requires bound tokens");

  if (policy.scope === "read write") {
    evaluateWrite(policy, settings, error, warn);
  }

  return { errors, warnings };
};
