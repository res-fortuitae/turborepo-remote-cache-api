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
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";
import type { ApiError } from "./cache/responses.ts";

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
 * Report every remaining failure as `fallback`, logging what it hides.
 *
 * Apply last, after `apiErrors` and after providing the route's layers, so a
 * dependency outage or bug becomes a fixed response while contract errors
 * pass through.
 */
const orContractError =
  (fallback: () => ContractError) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ContractError, R> =>
    effect.pipe(
      Effect.tapError((error) =>
        isContractError(error) ? Effect.void : Effect.logError("API request failed", error),
      ),
      Effect.mapError((error) => (isContractError(error) ? error : fallback())),
    );

/** Report every remaining failure as a 503 with `message`; see `orContractError`. */
export const orUnavailable = (message: string, code?: string) =>
  orContractError(() => new ServiceUnavailable({ message, ...(code ? { code } : {}) }));

/** Report every remaining failure as a 500 with `message`; see `orContractError`. */
export const orInternalError = (message: string, code?: string) =>
  orContractError(() => new InternalError({ message, ...(code ? { code } : {}) }));

/**
 * A 429 or 503 contract error as a response, with the `retry-after` header
 * that the contract's error encoding cannot carry.
 */
export const retryLater = (error: RateLimited | ServiceUnavailable, retryAfter?: number) =>
  HttpServerResponse.jsonUnsafe(
    {
      _tag: error._tag,
      code: error.code ?? (error._tag === "RateLimited" ? "rate_limited" : "service_unavailable"),
      message: error.message,
    },
    {
      status: error._tag === "RateLimited" ? 429 : 503,
      headers: retryAfter === undefined ? {} : { "retry-after": String(retryAfter) },
    },
  );

/** A request guard's refusal, with the limiter's `retry-after`. */
export const guardResponse = (error: ApiError) =>
  retryLater(
    error.status === 429
      ? new RateLimited({ code: error.code, message: error.message })
      : new ServiceUnavailable({ code: error.code, message: error.message }),
    error.retryAfter,
  );

/**
 * Drop `undefined` fields from plain objects and arrays, deeply.
 *
 * The HttpApi JSON codec writes an explicitly undefined optional field as
 * `null`; clients decoding responses with the plain contract schemas expect
 * the field to be absent, as `JSON.stringify` leaves it.
 */
const withoutUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUndefined);

  if (value === null || typeof value !== "object") return value;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .map(([key, field]) => [key, withoutUndefined(field)]),
  );
};

/**
 * Build a group's handler wrapper: run a handler with `layer`, translate auth
 * failures (`apiErrors`), report anything else with `fallback`, and send
 * results without undefined fields.
 */
export const apiHandler =
  <ROut, LE, LR>(
    layer: Layer.Layer<ROut, LE, LR>,
    fallback: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, ContractError, R>,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      // SAFETY: removing undefined fields keeps every value the contract type allows.
      Effect.map((result) => withoutUndefined(result) as A),
      apiErrors,
      Effect.provide(layer),
      fallback,
    );
