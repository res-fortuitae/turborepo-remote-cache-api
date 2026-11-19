import { CoordinatorClient } from "@repo/coordinator/client";
import { Database, schema } from "@repo/db";
import { and, eq } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { decodeProtectedHeader, errors, jwtVerify } from "jose";
import { KeyStore } from "../key-store.ts";
import type { Principal } from "../principal.ts";
import { CACHE_TOKEN_ALGORITHM, CacheTokenConfig } from "./config.ts";
import { CacheTokenInvalid, CacheTokenRevoked } from "./errors.ts";
import { makeKeyImporter, orgScope, projectScope, publicJwk } from "./keys.ts";
import { CacheTokenClaims } from "./schemas.ts";
import { CacheTokenVerifier, type CacheTokenVerifierService } from "./service.ts";

const invalid = (reason: CacheTokenInvalid["reason"], message: string) =>
  new CacheTokenInvalid({ reason, message });

const fromJoseError = (cause: unknown) => {
  if (cause instanceof errors.JWTExpired) return invalid("expired", cause.message);

  if (cause instanceof errors.JWTClaimValidationFailed) return invalid("claims", cause.message);

  if (cause instanceof errors.JWSSignatureVerificationFailed) {
    return invalid("signature", cause.message);
  }

  return invalid("malformed", cause instanceof Error ? cause.message : "invalid token");
};

const decodeHeader = Schema.decodeUnknownEffect(
  Schema.Struct({ alg: Schema.Literal(CACHE_TOKEN_ALGORITHM), kid: Schema.NonEmptyString }),
);

const decodeClaims = Schema.decodeUnknownEffect(CacheTokenClaims);

export const CacheTokenVerifierLive: Layer.Layer<
  CacheTokenVerifier,
  never,
  KeyStore | CacheTokenConfig | CoordinatorClient
> = Layer.effect(
  CacheTokenVerifier,
  Effect.gen(function* () {
    const keyStore = yield* KeyStore;
    const config = yield* CacheTokenConfig;
    const coordinator = yield* CoordinatorClient;
    const importKey = makeKeyImporter();
    const database = yield* Effect.serviceOption(Database);

    const findKey = Effect.fn("CacheTokenVerifier.findKey")(function* (
      token: string,
      validityAt?: number,
    ) {
      const header = yield* Effect.try({
        try: () => decodeProtectedHeader(token),
        catch: () => invalid("malformed", "token header is not a JWS header"),
      });

      const { kid } = yield* Effect.mapError(decodeHeader(header), () =>
        invalid("malformed", "token must be EdDSA-signed and name a kid"),
      );

      const set = Redacted.value(yield* keyStore.signingKeys);
      const key = Option.fromNullishOr(set.keys.find((candidate) => candidate.kid === kid));

      if (Option.isNone(key)) return yield* invalid("unknown_kid", `unknown kid ${kid}`);

      return yield* importKey(publicJwk(key.value));
    });

    const revokedIn = (scope: string, issuedEpoch: number) =>
      Effect.map(coordinator.isRevoked(scope, issuedEpoch), (revoked) =>
        revoked ? Option.some(scope) : Option.none(),
      );

    return {
      verify: Effect.fn("CacheTokenVerifier.verify")(function* (
        token: string,
        validityAt?: number,
      ) {
        const key = yield* findKey(token);
        const now = yield* Clock.currentTimeMillis;

        const { payload } = yield* Effect.tryPromise({
          try: () =>
            jwtVerify(token, key, {
              issuer: config.issuer,
              audience: config.issuer,
              algorithms: [CACHE_TOKEN_ALGORITHM],
              typ: "JWT",
              currentDate: new Date(validityAt ?? now),
              requiredClaims: ["sub", "jti", "iat", "nbf", "exp"],
            }),
          catch: fromJoseError,
        });

        const claims = yield* Effect.mapError(decodeClaims(payload), (error) =>
          invalid("claims", error.message),
        );

        if (claims.sub.startsWith("user:")) {
          const membership = claims.membership;
          if (!membership || Option.isNone(database))
            return yield* new CacheTokenRevoked({ scope: `member:${claims.org}` });
          const rows = yield* database.value
            .query("CacheTokenVerifier.membership", (db) =>
              db
                .select({ id: schema.member.id })
                .from(schema.member)
                .where(
                  and(
                    eq(schema.member.id, membership),
                    eq(schema.member.organizationId, claims.org),
                    eq(schema.member.userId, claims.sub.slice(5)),
                  ),
                ),
            )
            .pipe(Effect.mapError(() => invalid("claims", "membership unavailable")));
          if (!rows.length) return yield* new CacheTokenRevoked({ scope: `member:${claims.org}` });
        }

        const revoked = yield* Effect.all(
          [
            revokedIn(orgScope(claims.org), claims.epoch.org),
            revokedIn(projectScope(claims.prj), claims.epoch.prj),
          ],
          { concurrency: 2 },
        );

        for (const scope of revoked) {
          if (Option.isSome(scope)) return yield* new CacheTokenRevoked({ scope: scope.value });
        }

        return {
          cnf: claims.cnf,
          subject: claims.sub,
          uploadIdentity: claims.uploadIdentity,
          org: claims.org,
          project: claims.prj,
          scope: claims.scope,
          tokenId: claims.jti,
          issuedAt: claims.iat,
          expiresAt: claims.exp,
        } satisfies Principal;
      }),
      jwks: Effect.map(keyStore.signingKeys, (set) => ({
        keys: Redacted.value(set).keys.map((key) => ({
          ...publicJwk(key),
          alg: CACHE_TOKEN_ALGORITHM,
          use: "sig" as const,
        })),
      })),
    } satisfies CacheTokenVerifierService;
  }),
);
