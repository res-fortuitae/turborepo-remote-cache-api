import { schema, type DatabaseError } from "@repo/db";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { BetterAuthInstance } from "../options.ts";

export type AuthSession = BetterAuthInstance["$Infer"]["Session"];

/** A Better Auth call failed; `status` is the HTTP status it would have returned. */
export class AuthError extends Schema.TaggedError<AuthError>()("AuthError", {
  operation: Schema.String,
  status: Schema.Number,
  message: Schema.String,
  cause: Schema.Unknown,
}) {}

/** No valid session. `revoked` means the cache still held a session D1 no longer has. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {
  reason: Schema.Literals(["missing", "revoked"]),
}) {}

export interface AuthService {
  readonly reconcileAudit: Effect.Effect<number, AuthError>;
  /** Serves `/api/auth/*`. Better Auth turns its own errors into responses. */
  readonly handler: (request: Request) => Effect.Effect<Response, AuthError>;
  /** The session for these request headers. May come from the KV cache. */
  readonly getSession: (headers: Headers) => Effect.Effect<Option.Option<AuthSession>, AuthError>;
  readonly requireSession: (
    headers: Headers,
  ) => Effect.Effect<AuthSession, AuthError | Unauthenticated>;
  /**
   * Like `requireSession`, then confirms the session is still live in D1.
   * Use it for sensitive actions: admin changes, elevation, token issue.
   */
  readonly requireFreshSession: (
    headers: Headers,
    allowDevice?: boolean,
  ) => Effect.Effect<
    AuthSession & {
      session: typeof schema.session.$inferSelect;
      user: typeof schema.user.$inferSelect;
    },
    AuthError | Unauthenticated | DatabaseError
  >;
  /** Revokes every session of the caller's user. */
  readonly revokeSessions: (headers: Headers) => Effect.Effect<void, AuthError>;
}

export class Auth extends Context.Service<Auth, AuthService>()("@repo/auth/Auth") {}
