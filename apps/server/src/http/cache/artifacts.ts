import { invalidateUpload } from "./upload-cleanup.ts";
import { Anomalies, Quotas } from "@repo/artifacts";
import { admitQuotaUpload } from "./quota-upload.ts";
import { AuditLog } from "@repo/audit";
import { multipartRoute } from "./multipart.ts";
import { uploadChunked } from "./chunked-upload.ts";
import { and, eq } from "drizzle-orm";
import { cacheCredentialGuard, cacheAuthenticationGuard } from "../middleware/request-guards.ts";
import * as Effect from "effect/Effect";
import { Database as DatabaseService, schema } from "@repo/db";
import {
  ArtifactOpEmitter,
  ArtifactOpEmitterD1Uploads,
  AnalyticsEmitter,
  type ArtifactOperation,
  AnalyticsActivity,
} from "@repo/analytics";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { authorizeProjectCache } from "./project-cache.ts";
import { ApiError, artifactApi, type ArtifactScope } from "./artifact-api.ts";
import * as EdgeCache from "./edge-cache.ts";
import type { ServerLayers } from "../../layers/index.ts";

/** The Turborepo cache API (`/v8/artifacts`), wired to storage, quotas, analytics and authorization. */
export const makeArtifactRoutes = (layers: ServerLayers) => {
  const {
    bucket,
    token,
    env,
    edgeCacheEnabled,
    execution,
    databaseLayer,
    capabilities,
    rateLimitLayer,
    auditLayer,
    analyticsLayer,
    artifactAnalyticsLayer,
    analyticsScope,
    storageAccounting,
    activityLayer,
    cacheAuthorizationLayer,
    anomaliesLayer,
    quotasLayer,
    multipartLayer,
  } = layers;

  const emitOperation = (scope: ArtifactScope, operation: ArtifactOperation) =>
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

  const artifacts = artifactApi({
    recordUploadCleanup: (prefix, hash) => {
      const [orgId, projectId] = prefix.split("/");
      return orgId && projectId
        ? storageAccounting.record({ orgId, projectId }, hash, null).pipe(
            Effect.mapError(
              () =>
                new ApiError({
                  status: 503,
                  code: "accounting_unavailable",
                  message: "Upload cleanup accounting unavailable",
                }),
            ),
          )
        : Effect.void;
    },
    overQuota: (scope) =>
      !scope.credential || scope.credential.credentialType === "legacy"
        ? Effect.succeed(false)
        : Quotas.use((quotas) =>
            quotas
              .status({ orgId: scope.credential!.orgId, projectId: scope.credential!.projectId })
              .pipe(Effect.map((status) => status.overLimit)),
          ).pipe(
            Effect.provide(quotasLayer),
            Effect.mapError(
              () =>
                new ApiError({
                  status: 503,
                  code: "quota_unavailable",
                  message: "Quota status unavailable",
                }),
            ),
          ),
    withinUploadQuota: (scope, hash, size, upload) =>
      admitQuotaUpload(scope, hash, size, env.MAX_DIRECT_UPLOAD_BYTES, upload, {
        head: (key) =>
          bucket.head(key).pipe(
            Effect.mapError(
              () =>
                new ApiError({
                  status: 503,
                  code: "quota_storage",
                  message: "Upload accounting unavailable",
                }),
            ),
          ),
        remove: (key) =>
          bucket.delete(key).pipe(
            Effect.asVoid,
            Effect.mapError(
              () =>
                new ApiError({
                  status: 503,
                  code: "quota_storage",
                  message: "Upload cleanup unavailable",
                }),
            ),
          ),
      }).pipe(Effect.provide(quotasLayer)),
    uploadChunked: (key, body, options) =>
      Effect.flatMap(bucket.raw, (raw) => uploadChunked(raw, key, body, options)),
    multipart: (scope, recheck) =>
      multipartRoute(
        scope,
        recheck,
        (scope, operation) => execution.waitUntil(emitOperation(scope, operation)),
        (hash) =>
          EdgeCache.createArtifactCache(edgeCacheEnabled).remove(
            scope.prefix,
            hash,
            scope.cacheGeneration,
          ),
      ).pipe(
        Effect.provide(Layer.mergeAll(multipartLayer, quotasLayer)),
        Effect.mapError((error) =>
          error instanceof ApiError
            ? error
            : new ApiError({
                status:
                  error._tag === "QuotaExceeded" ? 403 : error._tag === "QuotaBusy" ? 429 : 503,
                code:
                  error._tag === "QuotaExceeded"
                    ? "over_limit"
                    : error._tag === "QuotaBusy"
                      ? "upload_busy"
                      : "multipart_unavailable",
                retryAfter: error._tag === "QuotaBusy" ? 1 : undefined,
                message: "Multipart upload unavailable",
              }),
        ),
      ),
    guard: (scope) => cacheCredentialGuard(scope).pipe(Effect.provide(rateLimitLayer)),
    guardAuthentication: cacheAuthenticationGuard.pipe(Effect.provide(rateLimitLayer)),
    authorize: (credential, url, action, request) =>
      authorizeProjectCache(credential, url, action, request).pipe(
        Effect.provide(cacheAuthorizationLayer),
        Effect.tap((scope) =>
          action === "cache:write" &&
          !url.pathname.endsWith("/abort") &&
          scope.credential?.credentialType !== "legacy"
            ? Effect.gen(function* () {
                if (
                  yield* Anomalies.use((a) => a.blocked(scope.credential!.projectId)).pipe(
                    Effect.provide(anomaliesLayer),
                  )
                )
                  return yield* new ApiError({
                    status: 403,
                    code: "anomaly_containment",
                    message: "Project writes are paused after a security alert",
                  });
                const db = yield* DatabaseService;
                const [active] = yield* db.query("Purge.writeFence", (q) =>
                  q
                    .select({ id: schema.artifactPurgeJob.id })
                    .from(schema.artifactPurgeJob)
                    .where(
                      and(
                        eq(schema.artifactPurgeJob.projectId, scope.credential!.projectId),
                        eq(schema.artifactPurgeJob.state, "queued"),
                      ),
                    )
                    .limit(1),
                );
                if (active)
                  return yield* new ApiError({
                    status: 409,
                    code: "purge_in_progress",
                    message: "Project writes are paused while a purge is running",
                  });
              }).pipe(Effect.provide(databaseLayer))
            : Effect.void,
        ),
        Effect.mapError((error) =>
          error instanceof ApiError
            ? error
            : new ApiError({
                status: 500,
                code: "unavailable",
                message: "Cache authorization unavailable",
              }),
        ),
      ),
    emitArtifactOp: emitOperation,
    auditDenial: (error) =>
      Effect.gen(function* () {
        const audit = yield* AuditLog;
        const request = yield* HttpServerRequest.HttpServerRequest;
        yield* audit.commit(
          {
            scope: "instance",
            actor: { type: "system", id: "cache-api", display: "Cache API" },
            action: "cache.authentication",
            target: { type: "cache", id: "cache-api" },
            outcome: "deny",
            reason: error.code,
            ip: request.headers["cf-connecting-ip"] ?? "",
            userAgent: request.headers["user-agent"] ?? "",
            requestId: crypto.randomUUID(),
            metadata: { method: request.method, status: error.status },
          },
          () => [],
        );
      }).pipe(
        Effect.provide(auditLayer.pipe(Layer.provide(databaseLayer))),
        Effect.mapError(
          () =>
            new ApiError({
              status: 500,
              code: "unavailable",
              message: "Cache audit unavailable",
            }),
        ),
      ),
    bucket: {
      ...bucket,
      invalidateUpload: (key, session) =>
        Effect.flatMap(bucket.raw, (raw) => invalidateUpload(raw, key, session)),
    },
    token,
    edgeCacheEnabled,
    cache: EdgeCache.createArtifactCache(edgeCacheEnabled),
    waitUntil: execution.waitUntil,
    maxUploadBytes: env.MAX_DIRECT_UPLOAD_BYTES,
    emitEvents: Effect.fn("Server.emitCacheEvents")(
      function* (team, events, scope) {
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
    ),
  });

  return artifacts;
};
