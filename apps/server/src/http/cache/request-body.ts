import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { ApiError, badRequest } from "./responses.ts";

/** Read the request body as JSON, failing with 413 once it exceeds `limit` bytes. */
export const readArtifactJson = (limit: number) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const decoder = new TextDecoder();
    let size = 0;
    const text = yield* Stream.runFoldEffect(
      request.stream,
      () => "",
      (text, chunk) => {
        size += chunk.byteLength;
        return size > limit
          ? Effect.fail(
              new ApiError({
                status: 413,
                code: "payload_too_large",
                message: "Artifact JSON body exceeds limit",
              }),
            )
          : Effect.succeed(text + decoder.decode(chunk, { stream: true }));
      },
    ).pipe(
      Effect.mapError((error) =>
        error instanceof ApiError ? error : badRequest("Invalid request body"),
      ),
    );
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
      text + decoder.decode(),
    ).pipe(Effect.mapError(() => badRequest("Invalid JSON body")));
  });
