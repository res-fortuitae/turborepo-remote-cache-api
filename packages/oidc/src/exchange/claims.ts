import { Schema } from "effect";
import type { VerifiedOidcToken } from "../verifier/service.ts";

export const snapshot = (verified: VerifiedOidcToken | undefined): Schema.JsonObject => {
  if (!verified) return {};

  const entries = Object.entries(verified.claims).filter(
    ([key, value]) =>
      [
        "iss",
        "sub",
        "aud",
        "jti",
        "iat",
        "nbf",
        "exp",
        "repository_id",
        "repository_owner_id",
        "repository",
        "ref",
        "event_name",
        "fork",
        "job_workflow_ref",
        "environment",
        "owner_id",
        "project_id",
        "namespace_id",
        "pipeline_source",
        "oidc.circleci.com/project-id",
        "oidc.circleci.com/org-id",
        "oidc.circleci.com/vcs-origin",
        "oidc.circleci.com/vcs-ref",
        "oidc.circleci.com/ssh-rerun",
        "organization_id",
        "pipeline_id",
        "build_branch",
        "build_source",
        "workspaceUuid",
        "repositoryUuid",
        "branchName",
        "deploymentEnvironment",
        "tid",
        "oid",
      ].includes(key) && Schema.is(Schema.Json)(value),
  );

  return Schema.decodeUnknownSync(Schema.JsonObject)(Object.fromEntries(entries));
};

export const writeIdentity = (verified: VerifiedOidcToken) =>
  Object.fromEntries(
    [
      ["provider", verified.issuer],
      ["repositoryId", verified.claims.repository_id],
      ["ref", verified.claims.ref],
      ["jobWorkflowRef", verified.claims.job_workflow_ref],
    ].filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length <= 128,
    ),
  );

export const uploadIdentity = (verified: VerifiedOidcToken) => ({
  provider: verified.issuer.length <= 128 ? verified.issuer : undefined,
  repositoryId:
    typeof verified.claims.repository_id === "string" && verified.claims.repository_id.length <= 128
      ? verified.claims.repository_id
      : undefined,
  ref:
    typeof verified.claims.ref === "string" && verified.claims.ref.length <= 128
      ? verified.claims.ref
      : undefined,
  jobWorkflowRef:
    typeof verified.claims.job_workflow_ref === "string" &&
    verified.claims.job_workflow_ref.length <= 128
      ? verified.claims.job_workflow_ref
      : undefined,
  commitSha:
    typeof verified.claims.sha === "string" && verified.claims.sha.length <= 128
      ? verified.claims.sha
      : undefined,
  runId:
    typeof verified.claims.run_id === "string" && verified.claims.run_id.length <= 128
      ? verified.claims.run_id
      : undefined,
});
