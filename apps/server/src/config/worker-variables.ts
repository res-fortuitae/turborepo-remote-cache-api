import * as Cloudflare from "@alchemy.run/cloudflare";
import type { DeployConfig } from "@repo/deploy-config";
import type { CapabilityReport } from "@repo/shared";
import * as Effect from "effect/Effect";
import { resolveDeployment } from "./deployment.ts";

/** A Basin catalog bucket the Worker queries over SQL. */
type SqlBucket = Pick<Cloudflare.R2.Bucket, "accountId" | "bucketName">;

export interface WorkerVariablesInput {
  readonly config: DeployConfig;
  readonly dev: boolean;
  readonly stage: string;
  readonly capabilities: CapabilityReport;
  readonly lifecycle?: { readonly accountId: string; readonly bucketName: string };
  readonly auditSql?: SqlBucket;
  readonly analyticsSql?: SqlBucket;
}

/**
 * The plain variables the deploy step binds to the Worker.
 *
 * Alchemy binds strings as `plain_text` and every other value as `json`, so the
 * Worker reads numbers, booleans and objects back already typed. Absent
 * settings are left out: local workerd rejects a binding without a value.
 */
export const workerVariables = (input: WorkerVariablesInput) => withoutUndefined(variables(input));

/** `A` with each key that may be `undefined` made optional instead. */
type Present<A> = { [K in keyof A as undefined extends A[K] ? never : K]: A[K] } & {
  [K in keyof A as undefined extends A[K] ? K : never]?: Exclude<A[K], undefined>;
};

/** Drop absent settings, keeping each present one's type. */
const withoutUndefined = <A extends Record<string, unknown>>(values: A) =>
  // SAFETY: only `undefined` entries are removed, and `Present` makes exactly those keys optional.
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Present<A>;

const variables = ({
  config,
  dev,
  stage,
  capabilities,
  lifecycle,
  auditSql,
  analyticsSql,
}: WorkerVariablesInput) => ({
  STORAGE_JURISDICTION: config.jurisdiction,
  LOCAL_RUNTIME: dev,
  CAPABILITIES: capabilities,
  RATE_LIMIT_STAGE: stage,
  EDGE_CACHE_ENABLED: resolveDeployment(config).edgeCacheEnabled,
  LEGACY_TOKEN_ENABLED: config.features.legacyToken === true,
  ANALYTICS_SAMPLE_RATES: config.analyticsSampleRates ?? {},
  MAX_ARTIFACT_BYTES: config.limits.maxArtifactBytes ?? 10_000_000_000,
  MAX_DIRECT_UPLOAD_BYTES: Math.min(
    config.limits.maxDirectUploadBytes ?? Number.MAX_SAFE_INTEGER,
    capabilities.directUploads.enabled ? 200_000_000 : 100_000_000,
  ),
  PROJECT_RETENTION_DAYS: config.limits.artifactRetentionDays,
  MAINTENANCE_RETENTION_DAYS: config.limits.maintenanceRetentionDays,
  IDENTITY_CEILINGS: config.identityCeilings ?? {},
  BOOTSTRAP_OWNER_EMAIL: config.bootstrapOwnerEmail,
  GROUP_LIMITS: config.groups,
  EMAIL_FROM: config.email?.from,
  OIDC_CUSTOM_ISSUERS: config.oidcCustomIssuers,
  OIDC_AUDIENCES: config.oidcAudiences,
  GITHUB_CLIENT_ID: config.githubApp?.clientId,
  R2_LIFECYCLE_ACCOUNT_ID: lifecycle?.accountId,
  R2_LIFECYCLE_BUCKET: lifecycle?.bucketName,
  R2_LIFECYCLE_JURISDICTION: lifecycle && config.jurisdiction,
  AUDIT_SQL_ACCOUNT: auditSql?.accountId,
  AUDIT_SQL_BUCKET: auditSql?.bucketName,
  ANALYTICS_SQL_ACCOUNT: analyticsSql?.accountId,
  ANALYTICS_SQL_BUCKET: analyticsSql?.bucketName,
});

/** The runtime shape of {@link workerVariables}, as Alchemy binds it. */
export type WorkerVariables = Cloudflare.InferEnv<ReturnType<typeof workerVariables>>;

/**
 * The Worker's variables, typed by {@link workerVariables}.
 *
 * Alchemy also runs the Worker initializer while planning, before bindings exist,
 * so read values while handling requests, not while building the initializer.
 */
export const WorkerVariables = Effect.map(
  Cloudflare.Workers.WorkerEnvironment,
  // SAFETY: the deploy step binds exactly `workerVariables`, so the env has its shape.
  (environment) => environment as WorkerVariables,
);
