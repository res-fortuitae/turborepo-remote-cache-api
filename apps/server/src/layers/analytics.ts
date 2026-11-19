import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  AnalyticsRollupsLive,
  AnalyticsError,
  AnalyticsEmitterBasin,
  ArtifactOpEmitterBasin,
  AnalyticsSampling,
  CacheEventsStream,
  ArtifactOpsStream,
  AnalyticsDrilldowns,
  AnalyticsDrilldownsLive,
  AnalyticsQueryCache,
  BasinSqlClientLive,
  BasinSqlConfig,
  AnalyticsInventory,
  StorageReconciliationLive,
  type AnalyticsScope,
  ActivityFlags,
  AnalyticsActivityLive,
  StorageAccounting,
  StorageAccountingLive,
} from "@repo/analytics";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { type ArtifactScope } from "../http/cache/artifact-api.ts";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { PlatformLayers } from "./platform.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings & PlatformLayers,
  | "bucket"
  | "kv"
  | "cacheEventsWriter"
  | "artifactOpsWriter"
  | "auditSqlSecret"
  | "env"
  | "databaseLayer"
  | "capabilities"
  | "selectedLayers"
>;

/** Analytics emitters, storage accounting, activity tracking, rollups and drill-downs. */
export const makeAnalyticsLayers = ({
  bucket,
  kv,
  cacheEventsWriter,
  artifactOpsWriter,
  auditSqlSecret,
  env,
  databaseLayer,
  capabilities,
  selectedLayers,
}: Dependencies) => {
  const basinAnalyticsEnabled =
    capabilities.analytics.enabled &&
    Boolean(env.ANALYTICS_SQL_BUCKET) &&
    Option.isSome(cacheEventsWriter) &&
    Option.isSome(artifactOpsWriter);
  const samplingLayer = Layer.succeed(AnalyticsSampling, env.ANALYTICS_SAMPLE_RATES);
  const analyticsLayer =
    basinAnalyticsEnabled && Option.isSome(cacheEventsWriter)
      ? AnalyticsEmitterBasin.pipe(
          Layer.provide(
            Layer.mergeAll(
              samplingLayer,
              Layer.succeed(CacheEventsStream, {
                // SAFETY: initialized binding captures its environment, as with the audit writer.
                send: (events) =>
                  cacheEventsWriter.value.send([...events]) as Effect.Effect<void, unknown>,
              }),
            ),
          ),
        )
      : selectedLayers;
  const artifactAnalyticsLayer =
    basinAnalyticsEnabled && Option.isSome(artifactOpsWriter)
      ? ArtifactOpEmitterBasin.pipe(
          Layer.provide(
            Layer.mergeAll(
              samplingLayer,
              Layer.succeed(ArtifactOpsStream, {
                // SAFETY: initialized binding captures its environment, as with the audit writer.
                send: (events) =>
                  artifactOpsWriter.value.send([...events]) as Effect.Effect<void, unknown>,
              }),
            ),
          ),
        )
      : undefined;
  const analyticsScope = (scope: ArtifactScope): AnalyticsScope => {
    const credential = scope.credential;
    const identity = credential?.principal.uploadIdentity;
    return {
      orgId:
        credential?.credentialType === "legacy"
          ? scope.prefix
          : (credential?.orgId ?? scope.prefix),
      projectId:
        credential?.credentialType === "legacy"
          ? scope.prefix
          : (credential?.projectId ?? scope.prefix),
      credentialType:
        credential?.credentialType === "cacheJwt"
          ? "jwt"
          : (credential?.credentialType ?? "legacy"),
      ...(credential
        ? {
            credentialId: credential.credentialId,
            interactive: credential.subject.startsWith("user:"),
          }
        : {}),
      ...(identity?.provider ? { ciProvider: identity.provider } : {}),
      ...(identity?.repositoryId ? { repoId: identity.repositoryId } : {}),
      ...(identity?.ref ? { ref: identity.ref } : {}),
    };
  };
  const storageAccounting = {
    record: (scope: AnalyticsScope, hash: string, bytes: number | null) =>
      Effect.flatMap(StorageAccounting, (accounting) => accounting.record(scope, hash, bytes)).pipe(
        Effect.provide(StorageAccountingLive.pipe(Layer.provide(databaseLayer))),
      ),
  };
  const activityLayer = AnalyticsActivityLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        databaseLayer,
        Layer.effect(
          ActivityFlags,
          Effect.map(kv.raw, (activityKv) => ({
            get: (key: string) => Effect.tryPromise(() => activityKv.get(key)),
            put: (key: string, value: string, ttl: number) =>
              Effect.tryPromise(() => activityKv.put(key, value, { expirationTtl: ttl })),
          })),
        ),
      ),
    ),
  );
  const recordDeleted = (keys: readonly string[], accounting: typeof StorageAccounting.Service) =>
    Effect.forEach(
      keys,
      (key) => {
        const [orgId, projectId, hash] = key.split("/");
        return orgId && projectId && hash
          ? accounting.record({ orgId, projectId }, hash, null)
          : Effect.void;
      },
      { concurrency: 1 },
    ).pipe(Effect.asVoid);
  const analyticsSqlLayer =
    basinAnalyticsEnabled &&
    Option.isSome(auditSqlSecret) &&
    env.ANALYTICS_SQL_ACCOUNT &&
    env.ANALYTICS_SQL_BUCKET
      ? BasinSqlClientLive.pipe(
          Layer.provide(
            Layer.effect(
              BasinSqlConfig,
              Effect.map(auditSqlSecret.value, (token) => ({
                accountId: env.ANALYTICS_SQL_ACCOUNT!,
                bucket: env.ANALYTICS_SQL_BUCKET!,
                token,
              })),
            ),
          ),
          Layer.provide(FetchHttpClient.layer),
        )
      : undefined;
  const analyticsRollupsLayer = analyticsSqlLayer
    ? AnalyticsRollupsLive.pipe(Layer.provide(Layer.mergeAll(databaseLayer, analyticsSqlLayer)))
    : undefined;

  const reconciliationLayer = StorageReconciliationLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        databaseLayer,
        StorageAccountingLive.pipe(Layer.provide(databaseLayer)),
        Layer.effect(
          AnalyticsInventory,
          Effect.map(bucket.raw, (raw) => ({
            list: (prefix: string, cursor?: string) =>
              Effect.tryPromise(async () => {
                const page = await raw.list({ prefix, cursor, limit: 10 });
                return {
                  objects: page.objects.map(({ key, size }) => ({ key, size })),
                  ...(page.truncated ? { cursor: page.cursor } : {}),
                };
              }).pipe(Effect.mapError((cause) => new AnalyticsError({ cause }))),
          })),
        ),
      ),
    ),
  );
  const drilldownLayer = analyticsSqlLayer
    ? AnalyticsDrilldownsLive.pipe(
        Layer.provide(analyticsSqlLayer),
        Layer.provide(
          Layer.effect(
            AnalyticsQueryCache,
            Effect.map(kv.raw, (raw) => ({
              get: (key: string) => Effect.tryPromise(() => raw.get(key)),
              put: (key: string, value: string, ttl: number) =>
                Effect.tryPromise(() => raw.put(key, value, { expirationTtl: ttl })),
            })),
          ),
        ),
      )
    : Layer.succeed(AnalyticsDrilldowns, {
        read: () =>
          Effect.fail(
            new AnalyticsError({ cause: "Basin drill-downs are unavailable in lite mode" }),
          ),
      });

  return {
    basinAnalyticsEnabled,
    samplingLayer,
    analyticsLayer,
    artifactAnalyticsLayer,
    analyticsScope,
    storageAccounting,
    activityLayer,
    recordDeleted,
    analyticsSqlLayer,
    analyticsRollupsLayer,
    reconciliationLayer,
    drilldownLayer,
  };
};

export type AnalyticsLayers = ReturnType<typeof makeAnalyticsLayers>;
