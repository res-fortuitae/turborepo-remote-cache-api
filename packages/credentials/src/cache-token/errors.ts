import * as Schema from "effect/Schema";

export class CacheTokenInvalid extends Schema.TaggedError<CacheTokenInvalid>()(
  "CacheTokenInvalid",
  {
    reason: Schema.Literals(["malformed", "unknown_kid", "signature", "expired", "claims"]),
    message: Schema.String,
  },
) {}

export class CacheTokenRevoked extends Schema.TaggedError<CacheTokenRevoked>()(
  "CacheTokenRevoked",
  { scope: Schema.String },
) {}

export class CacheTokenRequestInvalid extends Schema.TaggedError<CacheTokenRequestInvalid>()(
  "CacheTokenRequestInvalid",
  { message: Schema.String },
) {}
