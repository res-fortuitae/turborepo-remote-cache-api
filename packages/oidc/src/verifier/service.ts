import type { DatabaseError } from "@repo/db";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { JWTPayload } from "jose";
import type { OidcVerificationError } from "./errors.ts";

export interface VerifiedOidcToken {
  readonly claims: JWTPayload;
  /** Exact matched CI audience, for the trust policy and provenance/audit record. */
  readonly audience: string;
  readonly issuer: string;
  readonly subject: string;
  readonly tokenId: string;
  readonly expiresAt: number;
}

export class OidcVerifier extends Context.Service<
  OidcVerifier,
  {
    /** Consumes the jti only after signature and claim validation succeed. */
    readonly verify: (
      token: string,
    ) => Effect.Effect<VerifiedOidcToken, OidcVerificationError | DatabaseError>;
  }
>()("@repo/oidc/OidcVerifier") {}
