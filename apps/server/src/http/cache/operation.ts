import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { ArtifactOperation } from "@repo/analytics";
import { pathHash, type CachePath } from "./paths.ts";

/** Artifact reads, writes and queries are recorded; status, events and multipart are not. */
export const recordsOperation = (path: CachePath, method: string) =>
  !path.multipart &&
  (pathHash(path) !== undefined || (path.segment === undefined && method === "POST"));

/** The analytics record of one answered cache request. */
export const artifactOperation = (
  request: HttpServerRequest.HttpServerRequest,
  response: HttpServerResponse.HttpServerResponse,
  path: CachePath,
  startedAt: number,
  provenance: Record<string, string>,
): ArtifactOperation => {
  const method = request.method;
  const hash = pathHash(path);

  return {
    method,
    status: response.status,
    bytes:
      ["GET", "PUT"].includes(method) && response.status < 300
        ? Number(
            method === "GET"
              ? (response.headers["content-length"] ?? 0)
              : (request.headers["content-length"] ?? 0),
          )
        : 0,
    latencyMs: Math.max(0, Date.now() - startedAt),
    edgeCache:
      response.headers["x-edge-cache"] === "HIT"
        ? "HIT"
        : response.headers["x-edge-cache"] === "MISS"
          ? "MISS"
          : "BYPASS",
    ...(request.headers["cf-ray"] ? { colo: request.headers["cf-ray"].split("-").at(-1) } : {}),
    ...(request.headers["x-artifact-client-ci"]
      ? { clientCi: request.headers["x-artifact-client-ci"] }
      : {}),
    ...(hash ? { hash } : {}),
    ...(method === "PUT" && [202, 413].includes(response.status) ? { provenance } : {}),
  };
};
