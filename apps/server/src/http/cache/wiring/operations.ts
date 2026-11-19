import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Anomalies, Quotas } from "@repo/artifacts";
import {
  AnalyticsActivity,
  AnalyticsEmitter,
  ArtifactOpEmitter,
  ArtifactOpEmitterD1Uploads,
  type ArtifactOperation,
} from "@repo/analytics";
import type { CacheEvent } from "@repo/api-spec";
import type { ServerLayers } from "../../../layers/index.ts";
import type { ArtifactScope } from "../dependencies.ts";

/**
 * Record one artifact operation: upload anomaly signals, quota usage, stored
 * bytes, project activity and the operation itself. Never fails the request.
 */
export const makeEmitOperation =
  ({
    bucket,
    databaseLayer,
    capabilities,
    artifactAnalyticsLayer,
    analyticsScope,
    storageAccounting,
    activityLayer,
    anomaliesLayer,
    quotasLayer,
  }: ServerLayers) =>
  (scope: ArtifactScope, operation: ArtifactOperation) =>
    Effect.gen(function* () {
      const context = analyticsScope(scope);
      // Observe the stored size, including chunked/multipart uploads; repeated observations are idempotent.
      const stored =
        operation.method === "PUT" && operation.status === 202 && operation.hash
          ? yield* bucket
              .head(`${scope.prefix}/${operation.hash}`)
              .pipe(Effect.catchCause(() => Effect.succeed(null)))
          : null;
      if (
        stored &&
        operation.hash &&
        scope.credential &&
        scope.credential.credentialType !== "legacy"
      )
        yield* Anomalies.use((a) =>
          a.write(
            scope.credential!.orgId,
            scope.credential!.projectId,
            operation.hash!,
            stored.size,
            Boolean(stored.customMetadata?.tag),
            scope.credential!.principal.uploadIdentity ?? {},
          ),
        ).pipe(
          Effect.provide(anomaliesLayer),
          Effect.tapCause(Effect.logError),
          Effect.catchCause(() => Effect.void),
        );
      const enriched = stored ? { ...operation, bytes: stored.size } : operation;
      if (scope.credential?.credentialType !== "legacy")
        yield* Quotas.use((quotas) =>
          Effect.all([
            operation.method === "PUT" && operation.status === 202
              ? Effect.void
              : quotas.observe(context, enriched.bytes ?? 0),
            quotas.notify(context),
          ]),
        ).pipe(
          Effect.provide(quotasLayer),
          Effect.tapCause(Effect.logError),
          Effect.catchCause(() => Effect.void),
        );
      if (stored && operation.hash && scope.credential?.credentialType !== "legacy")
        yield* storageAccounting.record(context, operation.hash, stored.size).pipe(
          Effect.tapCause(Effect.logError),
          Effect.catchCause(() => Effect.void),
        );
      if (
        scope.credential?.credentialType !== "legacy" &&
        capabilities.analyticsMode !== "disabled"
      )
        yield* Effect.flatMap(AnalyticsActivity, (activity) =>
          activity.seen(context, operation.method === "GET" && operation.status === 200),
        ).pipe(
          Effect.provide(activityLayer),
          Effect.catchCause(() => Effect.void),
        );
      yield* Effect.all([
        Effect.flatMap(ArtifactOpEmitter, (emitter) => emitter.emit(context, enriched)).pipe(
          Effect.provide(ArtifactOpEmitterD1Uploads.pipe(Layer.provide(databaseLayer))),
          Effect.tapCause(Effect.logError),
          Effect.catchCause(() => Effect.void),
        ),
        artifactAnalyticsLayer
          ? Effect.flatMap(ArtifactOpEmitter, (emitter) => emitter.emit(context, enriched)).pipe(
              Effect.provide(artifactAnalyticsLayer),
              Effect.catchCause(() => Effect.void),
            )
          : Effect.void,
      ]);
    }).pipe(
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    );

/** Record Turbo's cache usage events, and mark the project active on a remote hit. */
export const makeEmitEvents = ({
  capabilities,
  analyticsLayer,
  analyticsScope,
  activityLayer,
}: ServerLayers) =>
  Effect.fn("Server.emitCacheEvents")(
    function* (team: string, events: readonly CacheEvent[], scope?: ArtifactScope) {
      const emitter = yield* AnalyticsEmitter;
      const [orgId = team, projectId = orgId] = team.split("/");
      const context = scope ? analyticsScope(scope) : { orgId, projectId };
      if (
        scope?.credential &&
        scope.credential.credentialType !== "legacy" &&
        capabilities.analyticsMode !== "disabled"
      )
        yield* Effect.flatMap(AnalyticsActivity, (activity) =>
          activity.seen(
            context,
            events.some((event) => event.source === "REMOTE" && event.event === "HIT"),
          ),
        ).pipe(
          Effect.provide(activityLayer),
          Effect.catchCause(() => Effect.void),
        );
      yield* emitter.emit(context, events);
    },
    Effect.provide(analyticsLayer),
    Effect.tapCause(Effect.logError),
    Effect.catchCause(() => Effect.void),
  );
