import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { GITHUB_ACTIONS_ISSUER } from "../issuer-registry.ts";

export const OidcVerifierSettings = Schema.Struct({
  allowedIssuers: Schema.Array(Schema.NonEmptyString),
  maxTokenAgeSeconds: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(3600)),
  clockSkewSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(60),
  ),
});

export class OidcVerifierConfig extends Context.Service<
  OidcVerifierConfig,
  typeof OidcVerifierSettings.Type
>()("@repo/oidc/OidcVerifierConfig") {}

export const OidcVerifierDefaults = Layer.succeed(OidcVerifierConfig, {
  allowedIssuers: [GITHUB_ACTIONS_ISSUER],
  maxTokenAgeSeconds: 600,
  clockSkewSeconds: 30,
});
