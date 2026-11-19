import { TrustPolicyRequest, type PolicyFinding } from "@repo/api-spec";
import { PublicOidcIssuer } from "@repo/deploy-config";
import { Schema } from "effect";

export type Finding = typeof PolicyFinding.Type;

export interface PolicyGuardrailSettings {
  readonly audiences: readonly string[];
  readonly maxTokenTtlSeconds: number;
  readonly allowedIssuers: readonly string[];
  readonly requireBoundTokens?: boolean;
  readonly workflowRefs?: readonly string[];
  readonly environments?: readonly string[];
}

export const valid = Schema.is(TrustPolicyRequest);
export const isPublicIssuer = Schema.is(PublicOidcIssuer);

export const immutableClaims: Readonly<Record<string, readonly string[]>> = {
  github: ["repository_id", "repository_owner_id"],
  vercel: ["owner_id", "project_id"],
  gitlab: ["project_id", "namespace_id"],
};

export type GuardrailReporter = (code: string, message: string, claim?: string) => number;
