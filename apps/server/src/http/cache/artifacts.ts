import type { ServerLayers } from "../../layers/index.ts";
import { artifactApi } from "./artifact-api.ts";
import * as EdgeCache from "./edge-cache.ts";
import { makeAuditDenial } from "./wiring/audit.ts";
import { makeAuthorize, makeGuards } from "./wiring/authorization.ts";
import { makeEmitEvents, makeEmitOperation } from "./wiring/operations.ts";
import { makeOverQuota, makeRecordUploadCleanup, makeWithinUploadQuota } from "./wiring/quotas.ts";
import type { CacheServices } from "./wiring/services.ts";
import { makeMultipart, makeUploadBucket, makeUploadChunked } from "./wiring/uploads.ts";

/** The cache API's dependencies: storage, quotas, analytics, authorization and audit. */
export const cacheDependencies = (layers: ServerLayers) => {
  const emitOperation = makeEmitOperation(layers);

  return {
    recordUploadCleanup: makeRecordUploadCleanup(layers),
    overQuota: makeOverQuota(layers),
    withinUploadQuota: makeWithinUploadQuota(layers),
    uploadChunked: makeUploadChunked(layers),
    multipart: makeMultipart(layers, emitOperation),
    ...makeGuards(layers),
    authorize: makeAuthorize(layers),
    emitArtifactOp: emitOperation,
    auditDenial: makeAuditDenial(layers),
    bucket: makeUploadBucket(layers),
    token: layers.token,
    edgeCacheEnabled: layers.edgeCacheEnabled,
    cache: EdgeCache.createArtifactCache(layers.edgeCacheEnabled),
    waitUntil: layers.execution.waitUntil,
    maxUploadBytes: layers.env.MAX_DIRECT_UPLOAD_BYTES,
    emitEvents: makeEmitEvents(layers),
  };
};

/** The Turborepo cache API (`/v8/artifacts`), wired to storage, quotas, analytics and authorization. */
export const makeArtifactRoutes = (layers: ServerLayers) =>
  artifactApi<CacheServices>(cacheDependencies(layers));
