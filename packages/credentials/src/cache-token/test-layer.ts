import { CoordinatorClient, CoordinatorClientTest } from "@repo/coordinator/client";
import * as Layer from "effect/Layer";
import { KeyStore, KeyStoreTest, KeyStoreTestControl } from "../key-store.ts";
import { CacheTokenConfig, DEFAULT_CACHE_TOKEN_TTL_SECONDS } from "./config.ts";
import { CacheTokenSigner, CacheTokenVerifier } from "./service.ts";
import { CacheTokenSignerLive } from "./signer.ts";
import { CacheTokenVerifierLive } from "./verifier.ts";

export const CACHE_TOKEN_TEST_ISSUER = "https://cache.test";

/**
 * Signer and verifier over in-memory generated keys and in-memory Coordinator
 * epochs, fresh per build. `KeyStoreTestControl` and `CoordinatorClient` stay
 * exposed so tests can rotate keys and revoke scopes.
 */
export const CacheTokensTest: Layer.Layer<
  | CacheTokenSigner
  | CacheTokenVerifier
  | KeyStore
  | KeyStoreTestControl
  | CoordinatorClient
  | CacheTokenConfig
> = Layer.mergeAll(CacheTokenSignerLive, CacheTokenVerifierLive).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      KeyStoreTest,
      CoordinatorClientTest,
      Layer.succeed(CacheTokenConfig, {
        issuer: CACHE_TOKEN_TEST_ISSUER,
        maxTtlSeconds: DEFAULT_CACHE_TOKEN_TTL_SECONDS,
      }),
    ),
  ),
);
