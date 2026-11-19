import * as Effect from "effect/Effect";
import { type CryptoKey, importJWK, type JWK } from "jose";
import type { OkpJwk, SigningKeySet } from "../key-store.ts";
import { CACHE_TOKEN_ALGORITHM } from "./config.ts";

export const orgScope = (org: string) => `org:${org}`;
export const projectScope = (project: string) => `project:${project}`;

export const publicJwk = ({ kty, crv, kid, x }: OkpJwk) => ({ kty, crv, kid, x });

/** Imported keys are immutable, so cache them per isolate by `kid` and key material. */
export const makeKeyImporter = () => {
  const imported = new Map<string, CryptoKey>();

  return (jwk: JWK & { readonly kid: string }) => {
    const cacheKey = `${jwk.kid}:${jwk.x}:${jwk.d === undefined ? "public" : "private"}`;
    const cached = imported.get(cacheKey);

    if (cached !== undefined) return Effect.succeed(cached);

    return Effect.promise(() => importJWK(jwk, CACHE_TOKEN_ALGORITHM)).pipe(
      Effect.map((key) => {
        // SAFETY: importJWK returns a CryptoKey for asymmetric JWKs.
        const cryptoKey = key as CryptoKey;
        imported.set(cacheKey, cryptoKey);

        return cryptoKey;
      }),
    );
  };
};

export const currentKey = (set: SigningKeySet) => {
  const key = set.keys.find((candidate) => candidate.kid === set.current);

  // KeyStore decoding guarantees `current` names a key.
  return key === undefined
    ? Effect.die(new Error("current signing key missing"))
    : Effect.succeed(key);
};
