import * as Schema from "effect/Schema";
import { Jwks } from "../jwks-cache.ts";
import { OidcVerifierSettings } from "./config.ts";

const Header = Schema.Struct({
  alg: Schema.String,
  kid: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
});

const Claims = Schema.Struct({
  iss: Schema.NonEmptyString,
  sub: Schema.NonEmptyString,
  jti: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
  aud: Schema.Union([Schema.NonEmptyString, Schema.Array(Schema.NonEmptyString)]),
  iat: Schema.Int,
  nbf: Schema.optional(Schema.Int),
  exp: Schema.Int,
});

const Discovery = Schema.Struct({ issuer: Schema.String, jwks_uri: Schema.String });
export const decodeClaims = Schema.decodeUnknownEffect(Claims);
export const decodeHeader = Schema.decodeUnknownSync(Header);
export const decodeDiscovery = Schema.decodeUnknownEffect(Discovery);
export const decodeJwks = Schema.decodeUnknownEffect(Jwks);
export const decodeConfig = Schema.decodeUnknownEffect(OidcVerifierSettings);
export const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
