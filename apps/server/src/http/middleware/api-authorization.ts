import { ApiAuthorization, BadRequest } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import { HttpApiError } from "effect/http-api";
import * as Layer from "effect/Layer";

/**
 * The contract's per-route middleware.
 *
 * Handlers authenticate and authorize themselves through the Auth and
 * Authorization services (see `apiErrors`). The middleware also wraps request
 * decoding, so it turns invalid params, queries and bodies into a 400 with the
 * documented `{ code, message }` body instead of the framework's default.
 */
export const ApiAuthorizationLive = Layer.succeed(ApiAuthorization, (handler) =>
  Effect.mapError(handler, (error) =>
    HttpApiError.HttpApiSchemaError.is(error)
      ? new BadRequest({ message: `Invalid request ${error.kind.toLowerCase()}` })
      : error,
  ),
);
