import { ReplayGuard } from "@repo/db";
import { OidcAudience, matchOidcAudience } from "@repo/deploy-config";
import { decodeJwt, decodeProtectedHeader, errors, jwtVerify } from "jose";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import { IssuerRegistry } from "../issuer-registry.ts";
import { JwksCache } from "../jwks-cache.ts";
import { OidcVerifierConfig } from "./config.ts";
import { invalid } from "./errors.ts";
import { createKeyLoader, makeKeyState, OidcVerifierKeyState } from "./keys.ts";
import { decodeClaims, decodeConfig, decodeHeader } from "./schemas.ts";
import { OidcVerifier } from "./service.ts";

export const OidcVerifierLive = Layer.effect(
  OidcVerifier,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const cache = yield* JwksCache;
    const registry = yield* IssuerRegistry;
    const replay = yield* ReplayGuard;
    const audiences = yield* OidcAudience;

    const config = yield* Effect.orDie(decodeConfig(yield* OidcVerifierConfig));

    if (audiences.length === 0)
      return yield* Effect.die(new Error("OIDC audience allowlist must not be empty"));

    const shared = yield* Effect.serviceOption(OidcVerifierKeyState);
    const { states, attempts, gate } = Option.getOrElse(shared, makeKeyState);

    const keysFor = createKeyLoader(client, cache, { states, attempts, gate });

    return {
      verify: Effect.fn("OidcVerifier.verify")(function* (token: string) {
        if (token.length > 16_384 || token.length === 0) return yield* invalid("malformed");

        const { header, untrusted } = yield* Effect.try({
          try: () => ({
            header: decodeHeader(decodeProtectedHeader(token)),
            untrusted: decodeJwt(token),
          }),
          catch: () => invalid("malformed"),
        });

        if (untrusted.iss === undefined || !config.allowedIssuers.includes(untrusted.iss))
          return yield* invalid("issuer");
        const found = registry.find(untrusted.iss);

        if (Option.isNone(found)) return yield* invalid("issuer");
        const issuer = found.value;

        if (!issuer.algorithms.some((alg) => alg === header.alg))
          return yield* invalid("signature");

        let state = yield* keysFor(issuer, false);

        if (!state.keys.keys.some((key) => key.kid === header.kid))
          state = yield* keysFor(issuer, true);

        if (!state.keys.keys.some((key) => key.kid === header.kid))
          return yield* invalid("unknown_kid");

        const now = yield* Clock.currentTimeMillis;

        const { payload } = yield* Effect.tryPromise({
          try: () =>
            jwtVerify(token, state.resolve, {
              issuer: issuer.issuer,
              audience: [...audiences],
              algorithms: [...issuer.algorithms],
              requiredClaims: [
                "sub",
                "iat",
                "exp",
                ...(issuer.optionalTokenId ? [] : ["jti"]),
                ...(issuer.optionalNotBefore ? [] : ["nbf"]),
              ],
              maxTokenAge: config.maxTokenAgeSeconds,
              clockTolerance: config.clockSkewSeconds,
              currentDate: new Date(now),
            }),
          catch: (error) =>
            invalid(
              error instanceof errors.JWTExpired
                ? "expired"
                : error instanceof errors.JWTClaimValidationFailed
                  ? error.claim === "aud"
                    ? "audience"
                    : "claims"
                  : "signature",
            ),
        });

        const claims = yield* decodeClaims(payload).pipe(Effect.mapError(() => invalid("claims")));

        if (
          claims.exp <= claims.iat ||
          (claims.nbf !== undefined && claims.nbf >= claims.exp) ||
          claims.exp - claims.iat > (issuer.maxTokenLifetimeSeconds ?? config.maxTokenAgeSeconds) ||
          (issuer.validateClaims !== undefined && !issuer.validateClaims(payload))
        )
          return yield* invalid("claims");
        const audience = matchOidcAudience(audiences, claims.aud);

        if (Option.isNone(audience)) return yield* invalid("audience");
        // Keep the row throughout the skew window, after which jose rejects this token.
        const acceptedUntil = (claims.exp + config.clockSkewSeconds) * 1000;

        // Hash signed content, not signature bytes (avoids alternate-signature replay).
        const tokenId =
          claims.jti ??
          (yield* Effect.tryPromise({
            try: async () =>
              "sha256:" +
              Array.from(
                new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(token.slice(0, token.lastIndexOf("."))),
                  ),
                ),
              )
                .map((byte) => byte.toString(16).padStart(2, "0"))
                .join(""),
            catch: () => invalid("unavailable"),
          }));

        if (!(yield* replay.claim(claims.iss, tokenId, acceptedUntil, now)))
          return yield* invalid("replay");

        return {
          claims: payload,
          audience: audience.value,
          issuer: claims.iss,
          subject: claims.sub,
          tokenId,
          expiresAt: claims.exp * 1000,
        };
      }),
    };
  }),
);

/** Keep the JWKS and cooldown across request layer builds without retaining request services. */
export const makeIsolateOidcVerifierLayer = () =>
  OidcVerifierLive.pipe(Layer.provide(Layer.succeed(OidcVerifierKeyState, makeKeyState())));

/** Use in the host's cron to delete replay IDs after the entire acceptance window. */
export const pruneOidcReplayIds = Effect.gen(function* () {
  const replay = yield* ReplayGuard;

  return yield* replay.purgeExpired(yield* Clock.currentTimeMillis);
});
