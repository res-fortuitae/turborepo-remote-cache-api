import type { CoordinatorError } from "@repo/coordinator/client";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { KeyStoreError } from "../key-store.ts";
import type { Principal } from "../principal.ts";
import type { CacheTokenInvalid, CacheTokenRequestInvalid, CacheTokenRevoked } from "./errors.ts";
import type { CacheTokenJwks, CacheTokenRequest, IssuedCacheToken } from "./schemas.ts";

export interface CacheTokenSignerService {
  readonly issue: (
    request: CacheTokenRequest,
  ) => Effect.Effect<IssuedCacheToken, CacheTokenRequestInvalid | KeyStoreError | CoordinatorError>;
}

export class CacheTokenSigner extends Context.Service<CacheTokenSigner, CacheTokenSignerService>()(
  "@repo/credentials/CacheTokenSigner",
) {}

export interface CacheTokenVerifierService {
  /** Signature, claims and revocation epochs; nothing else is stored. */
  readonly verify: (
    token: string,
    validityAt?: number,
  ) => Effect.Effect<
    Principal,
    CacheTokenInvalid | CacheTokenRevoked | KeyStoreError | CoordinatorError
  >;
  /** The `/.well-known/jwks.json` document: every active key, so both rotation keys verify. */
  readonly jwks: Effect.Effect<CacheTokenJwks, KeyStoreError>;
}

export class CacheTokenVerifier extends Context.Service<
  CacheTokenVerifier,
  CacheTokenVerifierService
>()("@repo/credentials/CacheTokenVerifier") {}
