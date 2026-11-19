import { ApiAuthorization, BadRequest } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import { HttpApiError } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** Request body limits by `group.endpoint`; every other API body is JSON up to 16 KiB. */
const bodyLimits: Record<string, number> = { "oidc.exchange": 24_576 };
const defaultBodyLimit = 16_384;

class BodyTooLarge extends Error {}

/**
 * Read the body up to `limit` bytes, even with a missing or false
 * Content-Length, and return the request rebuilt from those bytes.
 * workerd's `Request.text()` has no limit, so payload decoding must never
 * read the original body.
 */
const boundBody = (request: HttpServerRequest.HttpServerRequest, limit: number) =>
  Effect.gen(function* () {
    let size = 0;

    const chunks = yield* Stream.runCollect(
      Stream.mapEffect(request.stream, (chunk) => {
        size += chunk.byteLength;

        return size > limit ? Effect.fail(new BodyTooLarge()) : Effect.succeed(chunk);
      }),
    );

    const body = new Uint8Array(size);
    let offset = 0;

    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return HttpServerRequest.fromWeb(
      new Request(request.originalUrl, {
        method: request.method,
        headers: new Headers(request.headers),
        body,
      }),
    );
  }).pipe(
    Effect.mapError(
      () =>
        new BadRequest({ message: `Request body exceeds ${limit / 1024} KiB or is unreadable` }),
    ),
  );

/**
 * The contract's per-route middleware.
 *
 * Handlers authenticate and authorize themselves through the Auth and
 * Authorization services (see `apiErrors`). This middleware guards the
 * input around them: it bounds request bodies before anything reads them,
 * and turns invalid params, queries and bodies into a 400 with the
 * documented `{ code, message }` body.
 */
export const ApiAuthorizationLive = Layer.succeed(
  ApiAuthorization,
  (handler, { endpoint, group }) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      // Headers cannot prove a body is absent; the Web request's own body can.
      const hasBody = !(request.source instanceof Request) || request.source.body !== null;

      if (request.method === "GET" || request.method === "HEAD" || !hasBody) return yield* handler;

      const limit = bodyLimits[`${group.identifier}.${endpoint.identifier}`] ?? defaultBodyLimit;
      const bounded = yield* boundBody(request, limit);

      return yield* Effect.provideService(handler, HttpServerRequest.HttpServerRequest, bounded);
    }).pipe(
      Effect.mapError((error) =>
        HttpApiError.HttpApiSchemaError.is(error)
          ? new BadRequest({ message: `Invalid request ${error.kind.toLowerCase()}` })
          : error,
      ),
    ),
);
