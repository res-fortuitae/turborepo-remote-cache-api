import { HttpApiSchema } from "effect/http-api";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
  BadRequest,
  Conflict,
  Forbidden,
  InternalError,
  NotFound,
  RateLimited,
  ServiceUnavailable,
  Unauthorized,
} from "./errors.ts";

/**
 * The JSON body of every API error.
 *
 * `code` is the stable machine code; `_tag` names the error type and keeps
 * released clients, which decode by tag, compatible.
 */
export const ErrorBody = Schema.Struct({
  _tag: Schema.String,
  code: Schema.String,
  message: Schema.String,
});

type ApiError = Schema.Top & {
  readonly Encoded: { readonly _tag: string; readonly message: string; readonly code?: string };
};

/** Send an error with its HTTP status and, unless it carries one, its type's code. */
const transport = <E extends ApiError>(error: E, code: string, status: number) =>
  error.pipe(
    Schema.encodeTo(
      Schema.Struct({
        _tag: Schema.String,
        code: Schema.optional(Schema.String),
        message: Schema.String,
      }),
      SchemaTransformation.transform({
        // SAFETY: `error` decodes its own `_tag`, rejecting a body for another type.
        decode: (body) => body as E["Encoded"],
        encode: (encoded) => ({ ...encoded, code: encoded.code ?? code }),
      }),
    ),
    HttpApiSchema.status(status),
  );

// Transport annotations stay separate from the reusable error classes.
export const ApiErrors = [
  transport(BadRequest, "bad_request", 400),
  transport(Unauthorized, "unauthorized", 401),
  transport(Forbidden, "forbidden", 403),
  transport(NotFound, "not_found", 404),
  transport(Conflict, "conflict", 409),
  transport(RateLimited, "rate_limited", 429),
  transport(InternalError, "internal_error", 500),
  transport(ServiceUnavailable, "service_unavailable", 503),
] as const;
