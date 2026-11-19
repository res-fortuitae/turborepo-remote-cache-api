import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { ApiDependencies } from "./dependencies.ts";
import { isMultipartPath } from "./paths.ts";
import { ApiError, badRequest } from "./responses.ts";

/** Constant-time string comparison to avoid leaking the token via timing. */
export const safeEqual = (a: string, b: string) => {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;

  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }

  return diff === 0;
};

/** Artifacts are scoped per team (`teamId` or `slug` query param). */
export const legacyTeamScope = (url: URL) => {
  const team = url.searchParams.get("teamId") || url.searchParams.get("slug") || "default";

  return /^[\w.-]+$/.test(team)
    ? Effect.succeed(team)
    : Effect.fail(badRequest("Invalid teamId or slug"));
};

/**
 * Resolve the request's `Authorization` credential to an artifact scope.
 *
 * Writes (`PUT` and multipart uploads) need `cache:write`; everything else
 * `cache:read`. Without `authorize`, only the legacy shared bearer token is
 * accepted, and only when it is enabled.
 */
export const makeAuthenticate =
  <R>({
    authorize,
    token,
    legacyTokenEnabled = false,
    maxUploadBytes = 100_000_000,
  }: ApiDependencies<R>) =>
  (proofAlreadyVerified = false, validityAt?: number) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const header = request.headers["authorization"] ?? "";
      const match = /^(Bearer|DPoP) ([^\s,]+)$/i.exec(header);
      const value = match?.[2];
      const scheme = match?.[1]?.toLowerCase();

      if (!value) {
        return yield* new ApiError({
          status: 401,
          code: "unauthorized",
          message: "Missing bearer token",
        });
      }

      const url = new URL(request.url, "http://localhost");

      if (authorize) {
        return yield* authorize(
          value,
          url,
          request.method === "PUT" || isMultipartPath(url.pathname) ? "cache:write" : "cache:read",
          {
            method: request.method,
            dpop: request.headers.dpop,
            artifactTag: request.headers["x-artifact-tag"],
            scheme: scheme!,
            proofAlreadyVerified,
            validityAt,
          },
        );
      }

      if (scheme !== "bearer" || !legacyTokenEnabled || !safeEqual(value, Redacted.value(token))) {
        return yield* new ApiError({
          status: 401,
          code: "unauthorized",
          message: "Invalid token",
        });
      }

      return { prefix: yield* legacyTeamScope(url), maxUploadBytes };
    });
