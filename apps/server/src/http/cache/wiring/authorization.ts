import * as Effect from "effect/Effect";
import { and, eq } from "drizzle-orm";
import { Anomalies } from "@repo/artifacts";
import { Database as DatabaseService, schema } from "@repo/db";
import type { ServerLayers } from "../../../layers/index.ts";
import { cacheAuthenticationGuard, cacheCredentialGuard } from "../../middleware/request-guards.ts";
import type { ApiDependencies, ArtifactScope } from "../dependencies.ts";
import { authorizeProjectCache } from "../project-cache.ts";
import { ApiError } from "../responses.ts";

type AuthorizationRequest = Parameters<NonNullable<ApiDependencies<never>["authorize"]>>[3];

/**
 * Pause a project's writes while it is contained after a security alert or
 * while a purge is queued. Aborting a multipart upload stays allowed.
 */
const writeFence = (
  { databaseLayer, anomaliesLayer }: ServerLayers,
  scope: ArtifactScope,
  url: URL,
  action: "cache:read" | "cache:write",
) =>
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
    : Effect.void;

/** Resolve a cache credential to its project's scope, then apply the write fences. */
export const makeAuthorize =
  (layers: ServerLayers) =>
  (
    credential: string,
    url: URL,
    action: "cache:read" | "cache:write",
    request?: AuthorizationRequest,
  ) =>
    authorizeProjectCache(credential, url, action, request).pipe(
      Effect.provide(layers.cacheAuthorizationLayer),
      Effect.tap((scope) => writeFence(layers, scope, url, action)),
      Effect.mapError((error) =>
        error instanceof ApiError
          ? error
          : new ApiError({
              status: 500,
              code: "unavailable",
              message: "Cache authorization unavailable",
            }),
      ),
    );

/** Rate limits before authentication (per client) and after it (per credential). */
export const makeGuards = ({ rateLimitLayer }: ServerLayers) => ({
  guard: (scope: ArtifactScope) => cacheCredentialGuard(scope).pipe(Effect.provide(rateLimitLayer)),
  guardAuthentication: cacheAuthenticationGuard.pipe(Effect.provide(rateLimitLayer)),
});
