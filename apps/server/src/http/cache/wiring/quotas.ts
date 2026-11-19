import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Quotas } from "@repo/artifacts";
import type { ServerLayers } from "../../../layers/index.ts";
import type { ArtifactScope } from "../dependencies.ts";
import { admitQuotaUpload } from "../quota-upload.ts";
import { ApiError } from "../responses.ts";
import type { CacheServices } from "./services.ts";

/** Whether the project's quota is spent; legacy credentials have no quota. */
export const makeOverQuota =
  ({ quotasLayer }: ServerLayers) =>
  (scope: ArtifactScope) =>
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
        );

/** Run a direct upload only within the project's storage quota. */
export const makeWithinUploadQuota =
  ({ bucket, env, quotasLayer }: ServerLayers) =>
  (
    scope: ArtifactScope,
    hash: string,
    size: number | undefined,
    upload: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      ApiError,
      CacheServices | HttpServerRequest.HttpServerRequest
    >,
  ) =>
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
    }).pipe(Effect.provide(quotasLayer));

/** Release the stored bytes of an upload removed after its authorization recheck failed. */
export const makeRecordUploadCleanup =
  ({ storageAccounting }: ServerLayers) =>
  (prefix: string, hash: string) => {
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
  };
