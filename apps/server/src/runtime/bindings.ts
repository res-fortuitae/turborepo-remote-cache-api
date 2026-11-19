import { residencyFromEnvironment } from "../config/residency-storage.ts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { makeCoordinatorNamespace, Coordinator } from "@repo/coordinator";
import { WorkerVariables } from "../config/worker-variables.ts";
import {
  ArtifactBucket,
  AnalyticsBasin,
  AuditBasin,
  AuditCheckpointBucket,
  BasinSqlToken,
  BetterAuthSecret,
  CacheNamespace,
  Database,
  GitHubOAuthSecret,
  RequestRateLimits,
  SigningKey,
  R2LifecycleToken,
  TransactionalEmail,
} from "@repo/infra";
import * as Option from "effect/Option";

/** Every Cloudflare binding, secret and variable the Worker reads, acquired once per isolate. */
export const acquireWorkerBindings = Effect.gen(function* () {
  const bucket = yield* Cloudflare.R2.ReadWriteBucket(ArtifactBucket);
  // Bound now so domain packages can wrap them in their own tags (STV-512).
  const d1 = yield* Cloudflare.D1.QueryDatabase(Database);
  const kv = yield* Cloudflare.KV.ReadWriteNamespace(CacheNamespace);
  const coordinatorNamespace = yield* Coordinator;

  const rateBindings = yield* Effect.forEach(RequestRateLimits, ({ binding, limit, period }) =>
    Effect.gen(function* () {
      const client = yield* binding;

      return { client, limit, period };
    }),
  );

  const checkpointBucket = yield* Cloudflare.R2.ReadWriteBucket(AuditCheckpointBucket);
  const auditStream = yield* AuditBasin;
  const analyticsStreams = yield* AnalyticsBasin;
  const cacheEventsWriter = Option.isSome(analyticsStreams)
    ? Option.some(yield* Cloudflare.Basin.WriteStream(analyticsStreams.value.cacheEvents))
    : Option.none();
  const artifactOpsWriter = Option.isSome(analyticsStreams)
    ? Option.some(yield* Cloudflare.Basin.WriteStream(analyticsStreams.value.artifactOps))
    : Option.none();

  const auditWriter = Option.isSome(auditStream)
    ? Option.some(yield* Cloudflare.Basin.WriteStream(auditStream.value))
    : Option.none();

  const signingSecret = yield* Cloudflare.SecretsStore.ReadSecret(yield* SigningKey);
  const lifecycleSecret = yield* R2LifecycleToken;

  const lifecycleToken = Option.isSome(lifecycleSecret)
    ? Option.some(yield* Cloudflare.SecretsStore.ReadSecret(lifecycleSecret.value))
    : Option.none();

  const authSecret = yield* Cloudflare.SecretsStore.ReadSecret(yield* BetterAuthSecret);

  const githubOAuthSecret = yield* GitHubOAuthSecret;

  const githubSecret = Option.isSome(githubOAuthSecret)
    ? Option.some(yield* Cloudflare.SecretsStore.ReadSecret(githubOAuthSecret.value))
    : Option.none();

  const basinSecret = yield* BasinSqlToken;

  const auditSqlSecret = Option.isSome(basinSecret)
    ? Option.some(yield* Cloudflare.SecretsStore.ReadSecret(basinSecret.value))
    : Option.none();

  // Bound to the Worker as a secret at deploy time.
  const token = yield* Config.Redacted("TURBO_TOKEN");
  const email = yield* Cloudflare.Email.Send(yield* TransactionalEmail);
  const env = yield* WorkerVariables;
  // Alchemy resolves the custom domain, workers.dev URL, or local dev URL.
  // Deferred until request execution: the environment is absent at plan time.
  const publicUrl = yield* Cloudflare.Worker.URL;

  // Alchemy also evaluates this initializer while planning, before env bindings exist.
  // Resolve policy only when building request layers or looking up an object.
  const residency = () => residencyFromEnvironment(env.STORAGE_JURISDICTION);
  const coordinator = {
    getByName: (name: string) => {
      const policy = residency();
      // workerd cannot emulate jurisdiction namespaces; local state stays on disk.
      const jurisdiction = env.LOCAL_RUNTIME ? undefined : policy.jurisdiction;
      return makeCoordinatorNamespace(coordinatorNamespace, jurisdiction).getByName(name);
    },
  };

  const edgeCacheEnabled = env.EDGE_CACHE_ENABLED;
  const execution = yield* Cloudflare.Workers.WorkerExecutionContext;

  return {
    bucket,
    d1,
    kv,
    rateBindings,
    checkpointBucket,
    cacheEventsWriter,
    artifactOpsWriter,
    auditWriter,
    signingSecret,
    lifecycleToken,
    authSecret,
    githubSecret,
    auditSqlSecret,
    token,
    email,
    env,
    publicUrl,
    residency,
    coordinator,
    edgeCacheEnabled,
    execution,
  };
});

export type WorkerBindings = Effect.Success<typeof acquireWorkerBindings>;
