import * as Schema from "effect/Schema";
import { CacheScope, UploadIdentity, type Principal } from "../principal.ts";
import type { CACHE_TOKEN_ALGORITHM } from "./config.ts";

/** Revocation epochs the token was issued under, one per Coordinator scope. */
export const CacheTokenEpoch = Schema.Struct({ org: Schema.Int, prj: Schema.Int });

export const CacheTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  sub: Schema.NonEmptyString,
  membership: Schema.optional(Schema.String),
  uploadIdentity: Schema.optional(UploadIdentity),
  org: Schema.NonEmptyString,
  prj: Schema.NonEmptyString,
  scope: CacheScope,
  epoch: CacheTokenEpoch,
  cnf: Schema.optional(
    Schema.Struct({ jkt: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)) }),
  ),
  jti: Schema.NonEmptyString,
  iat: Schema.Int,
  nbf: Schema.Int,
  exp: Schema.Int,
});

export type CacheTokenClaims = typeof CacheTokenClaims.Type;

export const CacheTokenRequest = Schema.Struct({
  subject: Schema.NonEmptyString,
  membership: Schema.optional(Schema.String),
  uploadIdentity: Schema.optional(UploadIdentity),
  org: Schema.NonEmptyString,
  project: Schema.NonEmptyString,
  scope: CacheScope,
  /** Lower bound from the matching trust policy, if any. */
  cnf: Schema.optional(
    Schema.Struct({ jkt: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)) }),
  ),
  maxTtlSeconds: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
});

export type CacheTokenRequest = typeof CacheTokenRequest.Type;

export interface IssuedCacheToken {
  readonly token: string;
  readonly principal: Principal;
  readonly kid: string;
}

/** A published JSON Web Key Set: public halves only. */
export interface CacheTokenJwks {
  readonly keys: ReadonlyArray<{
    readonly kty: "OKP";
    readonly crv: "Ed25519";
    readonly kid: string;
    readonly x: string;
    readonly alg: typeof CACHE_TOKEN_ALGORITHM;
    readonly use: "sig";
  }>;
}
