import * as Schema from "effect/Schema";

export class OidcVerificationError extends Schema.TaggedError<OidcVerificationError>()(
  "OidcVerificationError",
  {
    reason: Schema.Literals([
      "malformed",
      "issuer",
      "audience",
      "claims",
      "expired",
      "signature",
      "unknown_kid",
      "replay",
      "unavailable",
    ]),
  },
) {}

export const invalid = (reason: OidcVerificationError["reason"]) =>
  new OidcVerificationError({ reason });
