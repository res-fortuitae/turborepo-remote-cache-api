import * as Cloudflare from "@alchemy.run/cloudflare";
import { CoordinatorLive } from "@repo/coordinator";
import { workerDomain } from "@repo/deploy-config";
import {
  AnalyticsBasin,
  AnalyticsCatalogBucket,
  AuditCatalogBucket,
  DashboardAssets,
} from "@repo/infra";
import { AlchemyContext } from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { loadDeployConfig } from "../scripts/config.ts";
import { DeploymentCapabilities } from "./config/capabilities.ts";
import { validateGitHubOAuth } from "./config/deployment.ts";
import { workerVariables } from "./config/worker-variables.ts";
import { makeHttpApp } from "./http/app.ts";
import { registerJobs } from "./jobs/schedule.ts";
import { makeServerLayers } from "./layers/index.ts";

/**
 * The remote cache Worker.
 *
 * The first effect describes the deployment (name, domain, limits, variables);
 * the second runs inside the Worker: it composes the domain layers, registers
 * the scheduled jobs and serves HTTP.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  Effect.gen(function* () {
    // Deployment config is local to the operator and absent from the Worker.
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };

    const config = yield* Effect.promise(() => loadDeployConfig());
    const { dev } = yield* AlchemyContext;
    const stage = yield* Stage;
    const domain = dev ? undefined : workerDomain(config, stage);

    const capabilities = yield* DeploymentCapabilities;

    if (capabilities === undefined)
      return yield* Effect.die(
        new Error("Deployment capabilities must be resolved by alchemy.run.ts"),
      );

    const githubOAuthSecret = yield* Config.option(
      Config.Redacted("GITHUB_OAUTH_CLIENT_SECRET"),
    ).pipe(Effect.orDie);

    validateGitHubOAuth(
      config,
      Option.isSome(githubOAuthSecret) && Redacted.value(githubOAuthSecret.value).length > 0,
    );

    const lifecycleAccount = yield* Config.option(Config.String("R2_LIFECYCLE_ACCOUNT_ID")).pipe(
      Effect.orDie,
    );

    const lifecycleBucket = yield* Config.option(Config.String("R2_LIFECYCLE_BUCKET")).pipe(
      Effect.orDie,
    );

    const env = workerVariables({
      config,
      dev,
      stage,
      capabilities,
      lifecycle:
        Option.isSome(lifecycleAccount) && Option.isSome(lifecycleBucket)
          ? { accountId: lifecycleAccount.value, bucketName: lifecycleBucket.value }
          : undefined,
      auditSql: !dev && capabilities.auditHistory.enabled ? yield* AuditCatalogBucket : undefined,
      analyticsSql:
        !dev && Option.isSome(yield* AnalyticsBasin) ? yield* AnalyticsCatalogBucket : undefined,
    });

    return {
      main: import.meta.url,
      name: !dev && stage === config.stages.production ? config.productionWorkerName : undefined,
      assets: DashboardAssets,
      domain,
      // Better Auth uses AsyncLocalStorage from node:async_hooks.
      compatibility: { date: "2026-08-31", flags: ["nodejs_compat"] },
      limits:
        config.limits.cpuMs === undefined || capabilities.workersPlan !== "paid"
          ? undefined
          : { cpuMs: config.limits.cpuMs },
      env,
    };
  }),
  Effect.gen(function* () {
    const layers = yield* makeServerLayers;

    yield* registerJobs(layers);

    return { fetch: yield* makeHttpApp(layers) };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Email.SendBinding,
        Cloudflare.R2.ReadWriteBucketBinding,
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.KV.ReadWriteNamespaceBinding,
        Cloudflare.SecretsStore.ReadSecretBinding,
        Cloudflare.Workers.RateLimitBinding,
        CoordinatorLive,
        Cloudflare.Basin.WriteStreamBinding,
        Cloudflare.Workers.CronEventSourceLive,
      ),
    ),
  ),
) {}
