import * as Data from "effect/Data";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { ArtifactMetadata } from "@repo/artifacts/cache";

/** A cache API failure, answered as `{ code, message }` with its status. */
export class ApiError extends Data.TaggedError("ApiError")<{
  readonly retryAfter?: number;
  readonly status: number;
  readonly code: string;
  readonly message: string;
}> {}

export const badRequest = (message: string) =>
  new ApiError({ status: 400, code: "bad_request", message });

/** The JSON body and `Retry-After` header every cache API error is answered with. */
export const errorResponse = (error: ApiError) =>
  HttpServerResponse.json(
    { code: error.code, message: error.message },
    {
      status: error.status,
      headers: error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {},
    },
  );

interface ArtifactResponseHeaders {
  [header: string]: string;
}

/** The `content-length` and `x-artifact-*` headers describing a stored artifact. */
export const artifactHeaders = (size: number, meta: ArtifactMetadata) => {
  const headers: ArtifactResponseHeaders = { "content-length": String(size) };

  if (meta.duration) headers["x-artifact-duration"] = meta.duration;

  if (meta.tag) headers["x-artifact-tag"] = meta.tag;

  if (meta.sha) headers["x-artifact-sha"] = meta.sha;

  if (meta.dirtyHash) headers["x-artifact-dirty-hash"] = meta.dirtyHash;

  return headers;
};
