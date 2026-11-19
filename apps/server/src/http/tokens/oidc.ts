import { Api, ExchangeResponse } from "@repo/api-spec";
import { CacheTokenVerifier } from "@repo/credentials";
import { OidcExchange } from "@repo/oidc";
import type { RateLimiter } from "@repo/ratelimit";
import { Effect, Layer, Schema, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { guardErrorResponse, oidcExchangeGuard } from "../middleware/request-guards.ts";

const encode = Schema.encodeEffect(ExchangeResponse);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
/** Token-authenticated CI endpoint. It never uses browser sessions or cookies. */
export const oidcApi = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "POST")
    return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
  const exchange = yield* OidcExchange;
  // Bound bytes while reading, even with missing/lying Content-Length or chunked bodies.
  const decoder = new TextDecoder();
  let size = 0;
  const input = yield* Stream.runFoldEffect(
    request.stream,
    () => "",
    (text, chunk) => {
      size += chunk.byteLength;
      return size > 24_576
        ? Effect.fail("oversized")
        : Effect.succeed(text + decoder.decode(chunk, { stream: true }));
    },
  ).pipe(
    Effect.flatMap((text) => decodeJson(text + decoder.decode())),
    Effect.catch(() => Effect.succeed(undefined)),
  );
  const response = yield* exchange.exchange(input, {
    ip: request.headers["cf-connecting-ip"] ?? "",
    userAgent: request.headers["user-agent"] ?? "",
    requestId: crypto.randomUUID(),
    dpop:
      request.headers.dpop === undefined
        ? undefined
        : {
            proof: request.headers.dpop,
            pathname: new URL(request.url, "http://localhost").pathname,
          },
  });
  return yield* HttpServerResponse.json(yield* encode(response));
}).pipe(
  Effect.catchTag("ExchangeError", (error) =>
    HttpServerResponse.json(
      {
        _tag:
          error.status === 429
            ? "RateLimited"
            : error.status === 503
              ? "ServiceUnavailable"
              : "Forbidden",
        code:
          error.status === 429
            ? "rate_limited"
            : error.status === 503
              ? "unavailable"
              : "forbidden",
        message:
          error.status === 429
            ? "Exchange rate limit exceeded"
            : error.status === 503
              ? "Exchange unavailable"
              : "Exchange denied",
      },
      { status: error.status, headers: error.status === 429 ? { "retry-after": "60" } : {} },
    ),
  ),
  Effect.map((response) => HttpServerResponse.setHeader(response, "cache-control", "no-store")),
);

const cacheTokenJwksApi = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET")
    return HttpServerResponse.empty({ status: 405, headers: { allow: "GET" } });
  const verifier = yield* CacheTokenVerifier;
  return yield* HttpServerResponse.json(yield* verifier.jwks);
});

export const cacheTokenJwksRoute = <E, R>(layer: Layer.Layer<CacheTokenVerifier, E, R>) =>
  cacheTokenJwksApi.pipe(
    Effect.provide(layer),
    Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 503 }))),
    Effect.map((response) => HttpServerResponse.setHeader(response, "cache-control", "no-store")),
  );

export const oidcRoute = <E, R>(layer: Layer.Layer<OidcExchange, E, R>) =>
  oidcApi.pipe(
    Effect.provide(layer),
    Effect.catch(() =>
      HttpServerResponse.json(
        { _tag: "ServiceUnavailable", code: "unavailable", message: "Exchange unavailable" },
        {
          status: 503,
          headers: { "cache-control": "no-store" },
        },
      ),
    ),
  );

/** The exchange behind its per-IP limit, which runs before the request body is read. */
const guardedExchange = <E, R, LR>(
  layer: Layer.Layer<OidcExchange, E, R>,
  rateLimit: Layer.Layer<RateLimiter, never, LR>,
) =>
  Effect.gen(function* () {
    const guard = yield* oidcExchangeGuard.pipe(Effect.provide(rateLimit), Effect.result);

    if (guard._tag === "Failure") return yield* guardErrorResponse(guard.failure);

    return yield* oidcRoute(layer);
  }).pipe(
    // Serializing these fixed response bodies cannot fail.
    Effect.orDie,
  );

/**
 * The OIDC exchange, served for the contract's `/oidc/exchange` and the
 * `/api/oidc/exchange` alias.
 *
 * The handler reads the raw body itself: it bounds the bytes while streaming,
 * binds DPoP proofs to the requested path, and keeps the error bodies and
 * `retry-after` headers released clients rely on.
 */
export const oidcRoutes = <E, R, LR>(
  layer: Layer.Layer<OidcExchange, E, R>,
  rateLimit: Layer.Layer<RateLimiter, never, LR>,
) => {
  const exchange = guardedExchange(layer, rateLimit);

  return {
    group: HttpApiBuilder.group(Api, "oidc", (handlers) =>
      handlers.handleRaw("exchange", () => exchange),
    ),
    alias: HttpRouter.add("*", "/api/oidc/exchange", exchange),
  };
};

/** The public keys that verify cache tokens, at the standard well-known path. */
export const jwksRoute = <E, R>(layer: Layer.Layer<CacheTokenVerifier, E, R>) =>
  HttpRouter.add("*", "/.well-known/jwks.json", cacheTokenJwksRoute(layer));
