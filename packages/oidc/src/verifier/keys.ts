import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import { createLocalJWKSet } from "jose";
import type { OidcIssuer } from "../issuer-registry.ts";
import { type Jwks, type JwksCache, JWKS_TTL_SECONDS } from "../jwks-cache.ts";
import { invalid } from "./errors.ts";
import { decodeDiscovery, decodeJson, decodeJwks } from "./schemas.ts";

/** One forced network refresh per issuer per 30 seconds, including failed attempts. */
export const OIDC_REFRESH_COOLDOWN_MILLIS = 30_000;

interface KeyState {
  readonly keys: Jwks;
  readonly resolve: ReturnType<typeof createLocalJWKSet>;
  readonly expiresAt: number;
}

export const makeKeyState = () => ({
  states: new Map<string, KeyState>(),
  attempts: new Map<string, number>(),
  gate: Semaphore.makeUnsafe(1),
});

export class OidcVerifierKeyState extends Context.Service<
  OidcVerifierKeyState,
  ReturnType<typeof makeKeyState>
>()("@repo/oidc/OidcVerifierKeyState") {}

export const createKeyLoader = (
  client: HttpClient.HttpClient,
  cache: typeof JwksCache.Service,
  { states, attempts, gate }: typeof OidcVerifierKeyState.Service,
) => {
  const getJson = Effect.fn("OidcVerifier.getJson")(function* (url: string) {
    // The injected client must not install redirect-following middleware.
    const response = yield* client.get(url);

    if (response.status !== 200) return yield* invalid("unavailable");
    // FetchHttpClient's response.json does not enforce MaxBodySize; bound the stream ourselves.
    const chunks: Uint8Array[] = [];

    const body = yield* Stream.runFoldEffect(
      response.stream,
      () => ({ size: 0, chunks }),
      (body, chunk) => {
        const size = body.size + chunk.byteLength;

        if (size > 64 * 1024) return Effect.fail(invalid("unavailable"));
        body.chunks.push(chunk);

        return Effect.succeed({ size, chunks: body.chunks });
      },
    );

    const bytes = new Uint8Array(body.size);
    let offset = 0;

    for (const chunk of body.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return yield* decodeJson(new TextDecoder().decode(bytes));
  });

  const load = Effect.fn("OidcVerifier.load")(function* (issuer: OidcIssuer) {
    attempts.set(issuer.issuer, yield* Clock.currentTimeMillis);

    const discovery = yield* getJson(
      `${issuer.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
    ).pipe(Effect.flatMap(decodeDiscovery));

    const uri = yield* Effect.try(() => new URL(discovery.jwks_uri));

    if (
      discovery.issuer !== issuer.issuer ||
      uri.protocol !== "https:" ||
      uri.username ||
      uri.password ||
      uri.hash ||
      !issuer.jwksOrigins.includes(uri.origin)
    ) {
      return yield* invalid("unavailable");
    }

    const keys = yield* getJson(uri.href).pipe(Effect.flatMap(decodeJwks));

    if (
      keys.keys.length === 0 ||
      keys.keys.length > 100 ||
      keys.keys.some((key) => key.kty === "oct" || "d" in key)
    ) {
      return yield* invalid("unavailable");
    }

    return keys;
  });

  const remoteKeys = (issuer: OidcIssuer) =>
    load(issuer).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
        credentials: "omit",
      }),
      Effect.timeout("5 seconds"),
      Effect.mapError(() => invalid("unavailable")),
    );

  const keysFor = (issuer: OidcIssuer, refresh: boolean) =>
    gate.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = states.get(issuer.issuer);

        if (!refresh && current !== undefined && current.expiresAt > now) return current;

        if (
          now - (attempts.get(issuer.issuer) ?? Number.NEGATIVE_INFINITY) <
          OIDC_REFRESH_COOLDOWN_MILLIS
        ) {
          if (current !== undefined && current.expiresAt > now) return current;

          return yield* invalid("unavailable");
        }

        const keys =
          issuer.pinnedKeys ??
          (yield* refresh
            ? cache.refresh(issuer.issuer, remoteKeys(issuer))
            : cache.get(issuer.issuer, remoteKeys(issuer)));

        // Apply the same public-key restrictions to values read from KV.
        if (
          keys.keys.length === 0 ||
          keys.keys.length > 100 ||
          keys.keys.some((key) => key.kty === "oct" || "d" in key)
        ) {
          return yield* invalid("unavailable");
        }

        const resolve = yield* Effect.try({
          try: () => createLocalJWKSet({ keys: keys.keys.map((key) => ({ ...key })) }),
          catch: () => invalid("unavailable"),
        });

        const state = { keys, resolve, expiresAt: now + JWKS_TTL_SECONDS * 1000 };
        states.set(issuer.issuer, state);

        return state;
      }),
    );

  return keysFor;
};
