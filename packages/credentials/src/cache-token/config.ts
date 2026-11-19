import { MAX_CACHE_TOKEN_TTL_SECONDS } from "@repo/api-spec";
import { CanonicalOrigin } from "@repo/deploy-config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const CACHE_TOKEN_ALGORITHM = "EdDSA";
/** The issue-time default; instance policy and trust policies only lower it. */

export const DEFAULT_CACHE_TOKEN_TTL_SECONDS = MAX_CACHE_TOKEN_TTL_SECONDS;

/** Decoded by the app from deployment config and supplied with `Layer.succeed`. */
export class CacheTokenConfig extends Context.Service<
  CacheTokenConfig,
  {
    /** Our canonical origin; both the `iss` and `aud` claims (STV-494). */
    readonly issuer: string;
    /** Instance policy ceiling on token lifetime. */
    readonly maxTtlSeconds: number;
  }
>()("@repo/credentials/CacheTokenConfig") {}

/** The instance policy may provide a stricter ceiling instead of this default. */
export const CacheTokenConfigLive = Layer.effect(
  CacheTokenConfig,
  Effect.map(CanonicalOrigin, (issuer) => ({
    issuer,
    maxTtlSeconds: DEFAULT_CACHE_TOKEN_TTL_SECONDS,
  })),
);
