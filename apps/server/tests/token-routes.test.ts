/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing. */
import { expect, test } from "bun:test";
import { DeveloperTokenApi } from "@repo/api-spec";
import { CacheTokenVerifier, DeveloperTokenError, DeveloperTokens } from "@repo/credentials";
import { ExchangeError, OidcExchange } from "@repo/oidc";
import { RateLimited, RateLimiter } from "@repo/ratelimit";
import { Effect, Layer } from "effect";
import { HttpApi } from "effect/http-api";
import { developerTokensGroup } from "../src/http/tokens/developer-tokens.ts";
import { ExchangeApi, exchangeRoutes, jwksRoute } from "../src/http/tokens/oidc.ts";
import { apiClient } from "./support/http-api.ts";

const calls = { exchange: [] as string[], issue: 0 };
const outcome: {
  exchange: ExchangeError["status"];
  issue: { readonly status: number; readonly code: string };
} = { exchange: 403, issue: { status: 403, code: "developer_tokens_disabled" } };

// SAFETY: each test double implements only the member the route under test calls.
const exchange = Layer.succeed(OidcExchange, {
  exchange: (_input: unknown, context: { readonly dpop?: { readonly pathname: string } }) => {
    calls.exchange.push(context.dpop?.pathname ?? "none");

    return Effect.fail(new ExchangeError({ status: outcome.exchange, reason: "denied" }));
  },
} as unknown as typeof OidcExchange.Service);

// SAFETY: as above, the developer token route only calls `issue`.
const tokens = Layer.succeed(DeveloperTokens, {
  issue: () => {
    calls.issue++;

    return Effect.fail(new DeveloperTokenError(outcome.issue));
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

const send = (
  request: Request,
  options: {
    readonly limited?: boolean;
    readonly tokens?: Layer.Layer<DeveloperTokens, string>;
  } = {},
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* apiClient(
        HttpApi.make("RemoteCache").add(DeveloperTokenApi),
        developerTokensGroup(options.tokens ?? tokens),
        {
          contract: {
            api: ExchangeApi,
            routes: exchangeRoutes(exchange, limiter(options.limited ?? false)),
          },
          extraRoutes: jwksRoute(verifier),
        },
      );

      return yield* client(request);
    }),
  );

const exchangeBody = { token: "ci-token", team: "org", project: "project" };
const developerBody = { team: "org", project: "project" };

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://cache.example${path}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const reset = () => {
  calls.exchange.length = 0;
  calls.issue = 0;
  outcome.exchange = 403;
  outcome.issue = { status: 403, code: "developer_tokens_disabled" };
};

test("the exchange is served at its contract path and the legacy alias, with DPoP bound to each", async () => {
  reset();

  const denied = await send(post("/oidc/exchange", exchangeBody, { dpop: "proof" }));
  const alias = await send(post("/api/oidc/exchange", exchangeBody, { dpop: "proof" }));

  expect(denied.status).toBe(403);
  expect(denied.headers.get("cache-control")).toBe("no-store");
  expect(await denied.json()).toEqual({
    _tag: "Forbidden",
    code: "forbidden",
    message: "Exchange denied",
  });
  expect(alias.status).toBe(403);
  expect(alias.headers.get("cache-control")).toBe("no-store");
  expect(calls.exchange).toEqual(["/oidc/exchange", "/api/oidc/exchange"]);
});

test("exchange refusals keep their statuses, tags, codes and retry-after", async () => {
  reset();
  outcome.exchange = 429;

  const limited = await send(post("/oidc/exchange", exchangeBody));

  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(limited.headers.get("cache-control")).toBe("no-store");
  expect(await limited.json()).toEqual({
    _tag: "RateLimited",
    code: "rate_limited",
    message: "Exchange rate limit exceeded",
  });

  outcome.exchange = 503;

  const unavailable = await send(post("/api/oidc/exchange", exchangeBody));

  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({
    _tag: "ServiceUnavailable",
    code: "unavailable",
    message: "Exchange unavailable",
  });
});

test("the per-IP exchange limit answers before the body is read or decoded", async () => {
  reset();

  for (const path of ["/oidc/exchange", "/api/oidc/exchange"])
    for (const body of [exchangeBody, "{broken", "x".repeat(30_000)]) {
      const limited = await send(post(path, body), { limited: true });

      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(limited.headers.get("cache-control")).toBe("no-store");
      expect(await limited.json()).toEqual({
        _tag: "RateLimited",
        code: "rate_limited",
        message: "Too many requests",
      });
    }

  expect(calls.exchange).toEqual([]);
});

test("the contract rejects a malformed exchange body before the exchange runs", async () => {
  reset();

  for (const body of ["{broken", { token: "ci-token" }]) {
    const response = await send(post("/oidc/exchange", body));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      _tag: "BadRequest",
      code: "bad_request",
      message: "Invalid request payload",
    });
  }

  expect(calls.exchange).toEqual([]);
});

test("exchange and developer token bodies are JSON whatever their content type", async () => {
  reset();

  const exchange = await send(
    post("/oidc/exchange", exchangeBody, { "content-type": "application/x-www-form-urlencoded" }),
  );
  const developer = await send(
    post("/tokens/dev", developerBody, { "content-type": "text/plain;charset=UTF-8" }),
  );

  expect(exchange.status).toBe(403);
  expect(developer.status).toBe(403);
  expect(calls.exchange).toHaveLength(1);
  expect(calls.issue).toBe(1);
});

test("token endpoints reject other methods", async () => {
  for (const path of ["/oidc/exchange", "/api/oidc/exchange", "/tokens/dev"]) {
    const response = await send(new Request(`https://cache.example${path}`));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }
});

test("developer tokens keep their error codes", async () => {
  reset();

  const disabled = await send(post("/tokens/dev", developerBody));

  expect(disabled.status).toBe(403);
  expect(disabled.headers.get("cache-control")).toBe("no-store");
  expect(await disabled.json()).toEqual({
    _tag: "Forbidden",
    code: "developer_tokens_disabled",
    message: "Developer token denied",
  });
  expect(calls.issue).toBe(1);

  for (const [status, code, tag] of [
    [400, "bad_request", "BadRequest"],
    [401, "unauthenticated", "Unauthorized"],
    [403, "forbidden", "Forbidden"],
    [503, "unavailable", "ServiceUnavailable"],
  ] as const) {
    outcome.issue = { status, code };

    const response = await send(post("/tokens/dev", developerBody));

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ _tag: tag, code });
  }

  outcome.issue = { status: 429, code: "rate_limited" };

  const limited = await send(post("/tokens/dev", developerBody));

  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(await limited.json()).toMatchObject({ _tag: "RateLimited", code: "rate_limited" });

  const invalid = await send(post("/tokens/dev", { team: "org" }));

  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ code: "bad_request" });

  const broken = await send(post("/tokens/dev", developerBody), {
    tokens: Layer.effect(DeveloperTokens, Effect.fail("no database")),
  });

  expect(broken.status).toBe(503);
  expect(await broken.json()).toMatchObject({ code: "unavailable" });
});

test("the JWKS is public and never cached", async () => {
  const response = await send(new Request("https://cache.example/.well-known/jwks.json"));

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ keys: [] });
});

test("request bodies are bounded before anything reads them: 24 KiB for the exchange, 16 KiB otherwise", async () => {
  reset();

  const padded = <A extends object>(body: A, bytes: number) => ({
    ...body,
    padding: "x".repeat(bytes),
  });

  for (const path of ["/oidc/exchange", "/api/oidc/exchange"]) {
    const read = await send(post(path, padded(exchangeBody, 20_000)));
    const oversized = await send(post(path, padded(exchangeBody, 25_000)));

    expect(read.status).toBe(403);
    expect(oversized.status).toBe(400);
    expect(((await oversized.json()) as { message: string }).message).toBe(
      "Request body exceeds 24 KiB or is unreadable",
    );
  }

  const developer = await send(post("/tokens/dev", padded(developerBody, 17_000)));

  // Each exchange read its 20 KB body; the developer token body never reached the handler.
  expect(calls.exchange).toHaveLength(2);
  expect(developer.status).toBe(400);
  expect(((await developer.json()) as { code: string }).code).toBe("bad_request");
  expect(calls.issue).toBe(0);
});
