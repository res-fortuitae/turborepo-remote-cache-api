import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { CacheEvents } from "@repo/api-spec";
import type { ApiDependencies, ArtifactScope, CacheRequest } from "../dependencies.ts";
import { readArtifactJson } from "../request-body.ts";
import { badRequest } from "../responses.ts";

const decodeEvents = Schema.decodeUnknownEffect(CacheEvents);

/** `POST /v8/artifacts/events`: record Turbo's cache usage events after the response. */
export const eventsEndpoint = <R>({
  waitUntil,
  emitEvents = () => Effect.void,
}: ApiDependencies<R>) => {
  const events = Effect.fn("Api.events")(function* (team: string, scope: ArtifactScope) {
    const events = yield* decodeEvents(yield* readArtifactJson(1_000_000)).pipe(
      Effect.mapError(() => badRequest("Invalid request body")),
    );

    yield* waitUntil(emitEvents(team, events, scope));

    return HttpServerResponse.empty({ status: 200 });
  });

  return ({ team, scope }: CacheRequest<R>) => events(team, scope);
};
