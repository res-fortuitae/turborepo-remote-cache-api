/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing. */
import { expect, test } from "bun:test";
import { DeveloperTokenApi, OidcApi } from "@repo/api-spec";
import { CacheTokenVerifier, DeveloperTokenError, DeveloperTokens } from "@repo/credentials";
import { ExchangeError, OidcExchange } from "@repo/oidc";
import { RateLimited, RateLimiter } from "@repo/ratelimit";
import { Effect, Layer } from "effect";
import { HttpApi } from "effect/http-api";
import { developerTokensGroup } from "../src/http/tokens/developer-tokens.ts";
import { jwksRoute, oidcRoutes } from "../src/http/tokens/oidc.ts";
import { apiClient } from "./support/http-api.ts";

const exchangeCalls: string[] = [];
const calls = { exchange: exchangeCalls, issue: 0 };

// SAFETY: each test double implements only the member the route under test calls.
const exchange = Layer.succeed(OidcExchange, {
  exchange: (_input: unknown, context: { readonly dpop?: { readonly pathname: string } }) => {
    calls.exchange.push(context.dpop?.pathname ?? "none");

    return Effect.fail(new ExchangeError({ status: 403, reason: "denied" }));
  },
} as unknown as typeof OidcExchange.Service);

// SAFETY: as above, the developer token route only calls `issue`.
const tokens = Layer.succeed(DeveloperTokens, {
  issue: () => {
    calls.issue++;

    return Effect.fail(new DeveloperTokenError({ status: 403, code: "developer_tokens_disabled" }));
  },
} as unknown as typeof DeveloperTokens.Service);

// SAFETY: as above, the JWKS route only reads `jwks`.
const verifier = Layer.succeed(CacheTokenVerifier, {
  jwks: Effect.succeed({ keys: [] }),
} as unknown as typeof CacheTokenVerifier.Service);

const limiter = (limited: boolean) =>
  Layer.succeed(RateLimiter, {
    check: () => (limited ? Effect.fail(new RateLimited({ retryAfter: 60 })) : Effect.void),
  });

const send = (request: Request, limited = false) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const oidc = oidcRoutes(exchange, limiter(limited));
      const client = yield* apiClient(
        HttpApi.make("RemoteCache").add(OidcApi, DeveloperTokenApi),
        Layer.mergeAll(oidc.group, developerTokensGroup(tokens)),
        Layer.mergeAll(oidc.alias, jwksRoute(verifier)),
      );

      return yield* client(request);
    }),
  );

const post = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://cache.example${path}`, { method: "POST", headers, body: "{}" });

test("the exchange is served at its contract path and the legacy alias, with DPoP bound to each", async () => {
  calls.exchange.length = 0;

  const denied = await send(post("/oidc/exchange", { dpop: "proof" }));
  const alias = await send(post("/api/oidc/exchange", { dpop: "proof" }));

  expect(denied.status).toBe(403);
  expect(denied.headers.get("cache-control")).toBe("no-store");
  expect(await denied.json()).toEqual({
    _tag: "Forbidden",
    code: "forbidden",
    message: "Exchange denied",
  });
  expect(alias.status).toBe(403);
  expect(calls.exchange).toEqual(["/oidc/exchange", "/api/oidc/exchange"]);
});

test("the per-IP exchange limit answers before the exchange runs", async () => {
  calls.exchange.length = 0;

  const limited = await send(post("/oidc/exchange"), true);

  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(calls.exchange).toEqual([]);
});

test("token endpoints reject other methods", async () => {
  const exchange = await send(new Request("https://cache.example/oidc/exchange"));
  const developer = await send(new Request("https://cache.example/tokens/dev"));

  expect(exchange.status).toBe(405);
  expect(exchange.headers.get("allow")).toBe("POST");
  expect(developer.status).toBe(405);
});

test("developer tokens keep their error code body", async () => {
  calls.issue = 0;

  const response = await send(post("/tokens/dev"));

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: "developer_tokens_disabled" });
  expect(calls.issue).toBe(1);
});

test("the JWKS is public and never cached", async () => {
  const response = await send(new Request("https://cache.example/.well-known/jwks.json"));

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ keys: [] });
});

test("request bodies are bounded before anything reads them: 24 KiB for the exchange, 16 KiB otherwise", async () => {
  calls.exchange.length = 0;
  calls.issue = 0;

  const body = (bytes: number) => JSON.stringify({ padding: "x".repeat(bytes) });
  const exchange = await send(
    new Request("https://cache.example/oidc/exchange", { method: "POST", body: body(20_000) }),
  );
  const developer = await send(
    new Request("https://cache.example/tokens/dev", { method: "POST", body: body(17_000) }),
  );

  // The exchange read its 20 KB body; the developer token body never reached the handler.
  expect(exchange.status).toBe(403);
  expect(calls.exchange).toHaveLength(1);
  expect(developer.status).toBe(400);
  expect(((await developer.json()) as { code: string }).code).toBe("bad_request");
  expect(calls.issue).toBe(0);
});
