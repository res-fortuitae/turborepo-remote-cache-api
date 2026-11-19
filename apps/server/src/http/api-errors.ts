import {
  BadRequest,
  Conflict,
  Forbidden,
  InternalError,
  NotFound,
  RateLimited,
  ServiceUnavailable,
  Unauthorized,
} from "@repo/api-spec";
import { AuthError, Unauthenticated } from "@repo/auth";
import { AuthzError } from "@repo/authz";
import * as Effect from "effect/Effect";

/** Failures from the Auth and Authorization services, shared by every API route. */
type SharedFailure = Unauthenticated | AuthError | AuthzError;

type SharedApiError = Unauthorized | Forbidden | RateLimited | InternalError | ServiceUnavailable;

/** An authentication failure, by the status Better Auth reported. */
const authFailure = (error: AuthError): SharedApiError =>
  error.status === 429
    ? new RateLimited({ message: "Too many authentication attempts" })
    : error.status === 403
      ? new Forbidden({ message: "Authentication failed" })
      : error.status >= 500
        ? new InternalError({ message: "Authentication failed" })
        : new Unauthorized({ message: "Authentication failed" });

const isShared = (error: unknown): error is SharedFailure =>
  error instanceof Unauthenticated || error instanceof AuthError || error instanceof AuthzError;

const translate = (error: SharedFailure): SharedApiError => {
  if (error instanceof Unauthenticated)
    return new Unauthorized({ message: "A live session is required" });

  if (error instanceof AuthError) return authFailure(error);

  return error.reason === "unavailable"
    ? new ServiceUnavailable({ message: "Permission check unavailable" })
    : new Forbidden({ message: "Permission denied" });
};

/**
 * Turn authentication and authorization failures into contract errors.
 *
 * Apply to a handler after its route-specific failures are mapped, so only
 * contract errors reach the response encoder.
 */
export const apiErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, SharedFailure> | SharedApiError, R> =>
  Effect.mapError(effect, (error) =>
    isShared(error) ? translate(error) : (error as Exclude<E, SharedFailure>),
  );

/** An error the API contract can encode as a response. */
export type ContractError =
  | BadRequest
  | Unauthorized
  | Forbidden
  | NotFound
  | Conflict
  | RateLimited
  | InternalError
  | ServiceUnavailable;

const contractErrors = [
  BadRequest,
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  RateLimited,
  InternalError,
  ServiceUnavailable,
];

const isContractError = (error: unknown): error is ContractError =>
  contractErrors.some((Class) => error instanceof Class);

/**
 * Report every remaining failure as a 503 with `message`.
 *
 * Apply last, after `apiErrors` and after providing the route's layers, so a
 * dependency outage becomes "unavailable" while contract errors pass through.
 */
export const orUnavailable =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ContractError, R> =>
    Effect.mapError(effect, (error) =>
      isContractError(error) ? error : new ServiceUnavailable({ message }),
    );
