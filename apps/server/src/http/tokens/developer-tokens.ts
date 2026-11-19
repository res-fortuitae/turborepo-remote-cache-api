import { Api } from "@repo/api-spec";
import { ExchangeResponse } from "@repo/shared";
import { DeveloperTokens } from "@repo/credentials";
import { Effect, Layer, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { readManagementJson } from "../admin/projects.ts";

export const developerTokenApi = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "POST")
    return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
  const tokens = yield* DeveloperTokens;
  const result = yield* tokens.issue(
    yield* readManagementJson(request),
    new Headers(request.headers),
  );
  return yield* HttpServerResponse.json(yield* Schema.encodeEffect(ExchangeResponse)(result));
}).pipe(
  Effect.catchTag("DeveloperTokenError", (error) =>
    HttpServerResponse.json(
      { code: error.code },
      { status: error.status, headers: error.status === 429 ? { "retry-after": "60" } : {} },
    ),
  ),
  Effect.catchTag("BadRequest", () =>
    HttpServerResponse.json({ code: "bad_request" }, { status: 400 }),
  ),
  Effect.map((response) => HttpServerResponse.setHeader(response, "cache-control", "no-store")),
);
export const developerTokenRoute = <E, R>(layer: Layer.Layer<DeveloperTokens, E, R>) =>
  developerTokenApi.pipe(
    Effect.provide(layer),
    Effect.catch(() =>
      HttpServerResponse.json(
        { code: "unavailable" },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
  );

/**
 * Developer tokens for signed-in users.
 *
 * The handler reads the raw body to keep its 16 KiB bound and the
 * `{ code }` error bodies and `retry-after` headers clients rely on.
 */
export const developerTokensGroup = <E, R>(layer: Layer.Layer<DeveloperTokens, E, R>) => {
  // Serializing these fixed response bodies cannot fail.
  const issue = developerTokenRoute(layer).pipe(Effect.orDie);

  return HttpApiBuilder.group(Api, "developerTokens", (handlers) =>
    handlers.handleRaw("issue", () => issue),
  );
};
