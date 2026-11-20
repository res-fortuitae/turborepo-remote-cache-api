import { ApiAuthorization, BadRequest } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import * as HttpHeaders from "effect/http/Headers";
import { HttpApiError } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** Request body limits by `group.endpoint`; every other API body is JSON up to 16 KiB. */
const bodyLimits: Record<string, number> = {
  "oidc.exchange": 24_576,
  "oidcAlias.exchange": 24_576,
};
const defaultBodyLimit = 16_384;

/**
 * The 400 message for an invalid body, by `group.endpoint`, where clients
 * show the server's message; every other invalid input is "Invalid request …".
 */
const invalidPayloadMessages: Record<string, string> = {
  "projectSettings.configureProjectQuotas": "Invalid quota settings",
  "projectSettings.configureOrgQuotas": "Invalid quota settings",
  "projectSettings.updateAnomalySettings": "Invalid anomaly settings",
  "projectSettings.updateArtifactSigning": "Invalid signing settings",
  "projectSettings.startPurge": "Invalid purge filter",
};

/**
 * Groups whose bodies are JSON whatever their Content-Type says: their
 * handlers once parsed the raw body, so released clients may send none.
 */
const jsonBodyGroups = new Set(["projectSettings", "oidc", "oidcAlias", "developerTokens"]);

const asJson = (request: HttpServerRequest.HttpServerRequest) =>
  request.modify({
    headers: HttpHeaders.set(request.headers, "content-type", "application/json"),
  });

const responseKinds = new Set(["Body", "ResponseHeaders"]);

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
  (handler, { endpoint, group }) => {
    const key = `${group.identifier}.${endpoint.identifier}`;

    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (request.method === "GET" || request.method === "HEAD") return yield* handler;

      // Headers cannot prove a body is absent; the Web request's own body can.
      const hasBody = !(request.source instanceof Request) || request.source.body !== null;
      const bounded = hasBody
        ? yield* boundBody(request, bodyLimits[key] ?? defaultBodyLimit)
        : request;

      return yield* Effect.provideService(
        handler,
        HttpServerRequest.HttpServerRequest,
        jsonBodyGroups.has(group.identifier) ? asJson(bounded) : bounded,
      );
    }).pipe(
      Effect.mapError((error) =>
        // Response encoding failures are the server's bug: they stay a 500.
        HttpApiError.HttpApiSchemaError.is(error) && !responseKinds.has(error.kind)
          ? new BadRequest({
              message:
                (error.kind === "Payload" ? invalidPayloadMessages[key] : undefined) ??
                `Invalid request ${error.kind.toLowerCase()}`,
            })
          : error,
      ),
    );
  },
);
