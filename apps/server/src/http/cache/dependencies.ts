import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { HttpBodyError } from "effect/http/HttpBody";
import type { ArtifactBucket, ArtifactStorageError, ArtifactStore } from "@repo/artifacts/cache";
import type { ArtifactOperation } from "@repo/analytics";
import type { ResolvedCredential } from "@repo/credentials";
import type { CacheEvent } from "@repo/api-spec";
import type { CanonicalOrigin } from "@repo/deploy-config";
import type { createArtifactCache } from "./edge-cache.ts";
import type { ApiError } from "./responses.ts";

export type {
  ArtifactBucket,
  StoredArtifact,
  StoredArtifactBody,
  ArtifactPutOptions,
} from "@repo/artifacts";

/** The storage prefix and limits an authenticated cache request runs under. */
export interface ArtifactScope {
  readonly prefix: string;
  readonly cacheGeneration?: number;
  readonly maxQueryHashes?: number;
  readonly requestsPerMinute?: number;
  readonly credential?: ResolvedCredential;
  readonly maxUploadBytes: number;
  readonly requireArtifactSigning?: boolean;
}

/**
 * Everything the cache API needs from its runtime. The handlers are
 * independent of the Worker so unit tests can supply an in-memory bucket.
 */
export interface ApiDependencies<R> {
  readonly recordUploadCleanup?: (prefix: string, hash: string) => Effect.Effect<void, ApiError, R>;
  readonly overQuota?: (scope: ArtifactScope) => Effect.Effect<boolean, ApiError, R>;
  readonly withinUploadQuota?: (
    scope: ArtifactScope,
    hash: string,
    bytes: number | undefined,
    upload: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      ApiError,
      R | HttpServerRequest.HttpServerRequest
    >,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    ApiError,
    R | HttpServerRequest.HttpServerRequest
  >;
  readonly uploadChunked?: (
    key: string,
    body: Stream.Stream<Uint8Array, unknown>,
    options: {
      maxBytes: number;
      customMetadata: Record<string, string>;
      httpMetadata: { contentType: string };
    },
  ) => Effect.Effect<void, ApiError, R>;
  readonly multipart?: (
    scope: ArtifactScope,
    recheck: Effect.Effect<ArtifactScope, ApiError, R | HttpServerRequest.HttpServerRequest>,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    ApiError,
    R | HttpServerRequest.HttpServerRequest
  >;
  readonly guard?: (scope: ArtifactScope) => Effect.Effect<void, ApiError, R>;
  readonly guardAuthentication?: Effect.Effect<
    void,
    ApiError,
    R | HttpServerRequest.HttpServerRequest
  >;
  readonly authorize?: (
    token: string,
    url: URL,
    action: "cache:read" | "cache:write",
    request?: {
      readonly method: string;
      readonly dpop?: string;
      readonly scheme: string;
      readonly artifactTag?: string;
      readonly proofAlreadyVerified?: boolean;
      readonly validityAt?: number;
    },
  ) => Effect.Effect<ArtifactScope, ApiError, R>;
  readonly auditDenial?: (
    error: ApiError,
  ) => Effect.Effect<void, ApiError, R | HttpServerRequest.HttpServerRequest>;
  readonly maxUploadBytes?: number;
  readonly legacyTokenEnabled?: boolean;
  readonly emitArtifactOp?: (
    scope: ArtifactScope,
    operation: ArtifactOperation,
  ) => Effect.Effect<void, never, R>;
  readonly emitEvents?: (
    team: string,
    events: readonly CacheEvent[],
    scope?: ArtifactScope,
  ) => Effect.Effect<void, never, R>;
  readonly bucket: ArtifactBucket<R>;
  readonly token: Redacted.Redacted<string>;
  readonly edgeCacheEnabled: boolean;
  readonly cache: ReturnType<typeof createArtifactCache>;
  readonly waitUntil: (effect: Effect.Effect<unknown, never, R>) => Effect.Effect<void, never, R>;
}

/** An authenticated cache request, as every endpoint handler receives it. */
export interface CacheRequest<R> {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly method: string;
  readonly scope: ArtifactScope;
  /** The scope's storage prefix. */
  readonly team: string;
  /** The `/v8/artifacts/` path segment, lowercased when it is a hash. */
  readonly segment: string | undefined;
  readonly provenance: Record<string, string>;
  /** Re-authenticates after the body is consumed, as of the request's start. */
  readonly recheck: Effect.Effect<ArtifactScope, ApiError, R | HttpServerRequest.HttpServerRequest>;
}

/** Answers one authenticated cache request. */
export type Endpoint<R> = (
  request: CacheRequest<R>,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  ApiError | ArtifactStorageError | HttpBodyError,
  R | ArtifactStore | CanonicalOrigin | HttpServerRequest.HttpServerRequest
>;
