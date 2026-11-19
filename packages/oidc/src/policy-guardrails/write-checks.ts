import type { TrustPolicyRequest } from "@repo/api-spec";
import type { GuardrailReporter, PolicyGuardrailSettings } from "./settings.ts";

export const evaluateWrite = (
  policy: typeof TrustPolicyRequest.Type,
  settings: PolicyGuardrailSettings,
  error: GuardrailReporter,
  warn: GuardrailReporter,
) => {
  const claims = policy.claims;

  const safeGithub =
    policy.provider !== "github" ||
    ((claims.event_name?.length ?? 0) > 0 &&
      claims.event_name?.every((event) =>
        ["push", "workflow_dispatch", "schedule"].includes(event),
      ) &&
      !claims.sub?.some((value) => value.endsWith(":pull_request")) &&
      !claims.fork?.some((value) => value === "true"));

  const safeVercel =
    policy.provider !== "vercel" ||
    (claims.environment?.length === 1 && claims.environment[0] === "production");

  const safeCircle =
    policy.provider !== "circleci" ||
    (!!claims["oidc.circleci.com/vcs-origin"]?.length &&
      !!claims["oidc.circleci.com/vcs-ref"]?.length &&
      claims["oidc.circleci.com/ssh-rerun"]?.length === 1 &&
      claims["oidc.circleci.com/ssh-rerun"]?.[0] === "false");

  // Buildkite's standard claims do not establish whether a branch build is a fork PR.
  const safeBuildkite = policy.provider !== "buildkite";

  const safeBitbucket =
    policy.provider !== "bitbucket" ||
    (!!claims.deploymentEnvironment?.length && !!claims.branchName?.length);

  const safeGitlab =
    policy.provider !== "gitlab" ||
    ((claims.pipeline_source?.length ?? 0) > 0 &&
      claims.pipeline_source?.every((value) => ["push", "web", "schedule"].includes(value)));

  if (
    !safeGithub ||
    !safeVercel ||
    !safeGitlab ||
    !safeCircle ||
    !safeBuildkite ||
    !safeBitbucket
  ) {
    if (policy.allowUntrustedWrites)
      warn(
        "untrusted_writes_enabled",
        "Explicit override allows writes from pull requests, forks or preview jobs",
      );
    else
      error(
        "untrusted_writes_forbidden",
        "Write policies must constrain trusted events or production; explicitly acknowledge untrusted writes to override",
      );
  } else if (policy.allowUntrustedWrites)
    warn("untrusted_writes_enabled", "Untrusted write override is enabled");

  if (policy.refPatterns?.some((pattern) => /[?*]/.test(pattern)))
    warn("broad_write_refs", "Write access uses a broad ref pattern", "refPatterns");

  if (!claims.job_workflow_ref?.length && !claims.environment?.length)
    warn("unrestricted_write_job", "Restrict writes to a workflow file or protected environment");

  for (const [claim, allowed] of [
    ["job_workflow_ref", settings.workflowRefs],
    ["environment", settings.environments],
  ] as const) {
    if (
      allowed?.length &&
      (!claims[claim]?.length || !claims[claim]?.every((value) => allowed.includes(value)))
    )
      error(
        "write_restriction_required",
        "Write policy must restrict this claim to the configured allowlist",
        claim,
      );
  }
};
