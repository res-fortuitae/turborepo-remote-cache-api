import {
  ExchangeHeaders,
  ExchangeRequest,
  Forbidden,
  OidcApi,
  RateLimited,
  ServiceUnavailable,
} from "@repo/api-spec";
import { CacheTokenVerifier } from "@repo/credentials";
import { OidcExchange } from "@repo/oidc";
import type { RateLimiter } from "@repo/ratelimit";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpApi, HttpApiBuilder } from "effect/http-api";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { apiRouteServices } from "../api.ts";
import { apiHandler, guardResponse, orUnavailable, retryLater } from "../api-errors.ts";
import { oidcExchangeGuard } from "../middleware/request-guards.ts";
import { ExchangeAliasApi } from "./exchange-alias.ts";

// The exchange service decodes its own input, so it takes the request as sent.
const encodeRequest = Schema.encodeEffect(ExchangeRequest);

/**
 * Token-authenticated CI exchange. It never uses browser sessions or cookies,
 * and binds a DPoP proof to the path the client actually requested.
 */
const exchange = ({
  request,
  headers,
  payload,
}: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly headers: typeof ExchangeHeaders.Type;
  readonly payload: typeof ExchangeRequest.Type;
}) =>
  Effect.gen(function* () {
    const exchange = yield* OidcExchange;

    return yield* exchange.exchange(yield* encodeRequest(payload), {
      ip: request.headers["cf-connecting-ip"] ?? "",
      userAgent: request.headers["user-agent"] ?? "",
      requestId: crypto.randomUUID(),
      dpop:
        headers.dpop === undefined
          ? undefined
          : {
              proof: Redacted.value(headers.dpop),
              pathname: new URL(request.url, "http://localhost").pathname,
            },
    });
  }).pipe(
    Effect.catchTag("ExchangeError", (error) =>
      error.status === 429
        ? Effect.succeed(
            retryLater(new RateLimited({ message: "Exchange rate limit exceeded" }), 60),
          )
        : Effect.fail(
            error.status === 503
              ? new ServiceUnavailable({ code: "unavailable", message: "Exchange unavailable" })
              : new Forbidden({ message: "Exchange denied" }),
          ),
    ),
  );

/** The contract's exchange endpoint and its legacy alias, served by `exchangeRoutes`. */
export const ExchangeApi = HttpApi.make("RemoteCache").add(OidcApi, ExchangeAliasApi);

/**
 * The OIDC exchange, served for the contract's `/oidc/exchange` and the
 * `/api/oidc/exchange` alias. Each is a plain route around the contract
 * endpoint, so the per-IP limit runs before the contract middleware bounds
 * the body and decodes it. Released clients read the refusals' `_tag` and
 * `code`; 429s carry `retry-after`.
 */
export const exchangeRoutes = <A, E, R, LR>(
  layer: Layer.Layer<A, E, R>,
  rateLimit: Layer.Layer<RateLimiter, never, LR>,
) => {
  const serve = apiHandler(layer, orUnavailable("Exchange unavailable", "unavailable"));
  const guard = Effect.result(oidcExchangeGuard.pipe(Effect.provide(rateLimit)));

  const route = (group: "oidc" | "oidcAlias") =>
    HttpRouter.use((router) =>
      Effect.gen(function* () {
        const endpoint = yield* HttpApiBuilder.endpoint(ExchangeApi, group, "exchange", (input) =>
          serve(exchange(input)),
        );

        yield* router.add(
          "POST",
          ExchangeApi.groups[group].endpoints.exchange.path,
          Effect.gen(function* () {
            const allowed = yield* guard;

            return allowed._tag === "Failure" ? guardResponse(allowed.failure) : yield* endpoint;
          }),
        );
      }),
    );

  return Layer.mergeAll(route("oidc"), route("oidcAlias")).pipe(Layer.provide(apiRouteServices));
};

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

/** The public keys that verify cache tokens, at the standard well-known path. */
export const jwksRoute = <E, R>(layer: Layer.Layer<CacheTokenVerifier, E, R>) =>
  HttpRouter.add("*", "/.well-known/jwks.json", cacheTokenJwksRoute(layer));
