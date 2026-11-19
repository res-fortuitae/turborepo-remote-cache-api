import type { IdentityCeilings } from "@repo/deploy-config";
import { Context, Layer } from "effect";

/** A small skew margin, never an extension past instance or policy ceilings. */
export const OIDC_EXCHANGE_MARGIN_SECONDS = 30;

export class ExchangeConfig extends Context.Service<ExchangeConfig, IdentityCeilings>()(
  "@repo/oidc/ExchangeConfig",
) {}

export const ExchangeConfigLive = Layer.succeed(ExchangeConfig, {});
