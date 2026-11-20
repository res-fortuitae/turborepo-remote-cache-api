import { RateLimiter } from "@repo/ratelimit";
import { Effect, Layer } from "effect";
import { HttpApi } from "effect/http-api";
import { ExchangeApi, exchangeRoutes } from "../../src/http/tokens/oidc.ts";
import { apiClient } from "./http-api.ts";

/** A per-IP limiter that never refuses. */
export const unlimited = Layer.succeed(RateLimiter, { check: () => Effect.void });

/**
 * Serve the OIDC exchange routes as the Worker does, over the `OidcExchange`
 * the test provides.
 */
export const exchangeClient = (rateLimit: Layer.Layer<RateLimiter> = unlimited) =>
  apiClient(HttpApi.make("RemoteCache"), Layer.empty, {
    contract: { api: ExchangeApi, routes: exchangeRoutes(Layer.empty, rateLimit) },
  });
