import type { RateLimiter } from "@repo/ratelimit";
import type { AuthSettings } from "@repo/deploy-config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ApiKeys } from "../api-keys/make-api-keys.ts";
import type { BetterAuthInstance } from "../options.ts";
import { callBetterAuth } from "./better-auth.ts";
import type { AuthService } from "./service.ts";

/** Serves `/api/auth/*`: rate limiting, device-session limits and the cache-key routes. */
export const authHandler =
  ({
    auth,
    config,
    limiter,
    keys,
    getSession,
    requireFreshSession,
  }: {
    readonly auth: BetterAuthInstance;
    readonly config: AuthSettings;
    readonly limiter: typeof RateLimiter.Service;
    readonly keys: ApiKeys;
    readonly getSession: AuthService["getSession"];
    readonly requireFreshSession: AuthService["requireFreshSession"];
  }) =>
  (request: Request) =>
    Effect.gen(function* () {
      const path = new URL(request.url).pathname;
      // Aggregate IP guard also covers our custom routes, outside Better Auth's router.
      yield* limiter.check(request.headers.get("cf-connecting-ip") ?? "unknown", {
        name: "auth-ip",
        limit: 60,
        period: 60,
      });

      // Device sessions authorize only developer-token issuance and session lifecycle.
      if (
        !["/api/auth/get-session", "/api/auth/sign-out", "/api/auth/organization/list"].includes(
          path,
        )
      ) {
        const current = yield* getSession(request.headers);
        if (Option.isSome(current) && current.value.session.token.startsWith("device_"))
          return new Response(null, { status: 403 });
      }

      // Stock routes accept mutable plugin controls; expose only the constrained API.
      if (path.startsWith("/api/auth/api-key/")) return new Response(null, { status: 404 });

      if (!path.startsWith("/api/auth/cache-keys/"))
        return yield* callBetterAuth("Auth.handler", () => auth.handler(request)).pipe(
          Effect.map((response) => {
            if (response.status !== 429 && !path.startsWith("/api/auth/device")) return response;
            // Pinned Better Auth emits X-Retry-After; expose the standard header too.
            const headers = new Headers(response.headers);
            if (response.status === 429)
              headers.set("Retry-After", headers.get("x-retry-after") ?? "60");
            headers.set("Cache-Control", "no-store");
            return new Response(response.body, { status: response.status, headers });
          }),
        );
      const origin = request.headers.get("origin");

      if (!origin || ![config.baseURL, ...config.trustedOrigins].includes(origin))
        return new Response(null, { status: 403 });

      return yield* Effect.gen(function* () {
        const session = yield* requireFreshSession(request.headers);

        return yield* callBetterAuth("Auth.cacheKeys", () => keys.handle(request, session.user.id));
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(
            Response.json(
              { code: "cache_key_request_failed" },
              {
                status:
                  error._tag === "Unauthenticated"
                    ? 401
                    : error._tag === "AuthError"
                      ? error.status
                      : 500,
                headers: { "Cache-Control": "no-store" },
              },
            ),
          ),
        ),
      );
    }).pipe(
      Effect.catchTags({
        RateLimited: (error) =>
          Effect.succeed(
            Response.json(
              { code: "rate_limited" },
              {
                status: 429,
                headers: { "Retry-After": String(error.retryAfter), "Cache-Control": "no-store" },
              },
            ),
          ),
        RateLimitUnavailable: () =>
          Effect.succeed(Response.json({ code: "unavailable" }, { status: 503 })),
      }),
    );
