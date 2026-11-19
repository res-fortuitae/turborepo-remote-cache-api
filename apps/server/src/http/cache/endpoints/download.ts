import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArtifactStore, type ArtifactMetadata } from "@repo/artifacts/cache";
import { MAX_EDGE_ARTIFACT_BYTES } from "@repo/api-spec";
import type { ApiDependencies, CacheRequest } from "../dependencies.ts";
import { ApiError, artifactHeaders } from "../responses.ts";

/**
 * `GET /v8/artifacts/:hash`: stream the artifact, from the datacenter's edge
 * cache when it holds a copy, and fill that cache after a miss.
 */
export const downloadEndpoint = <R>({ edgeCacheEnabled, cache, waitUntil }: ApiDependencies<R>) => {
  const download = Effect.fn("Api.download")(function* (
    team: string,
    hash: string,
    generation = 0,
  ) {
    const cached = edgeCacheEnabled ? yield* cache.match(team, hash, generation) : undefined;

    if (cached?.body) {
      return HttpServerResponse.raw(cached.body, {
        status: 200,
        headers: { ...Object.fromEntries(cached.headers), "x-edge-cache": "HIT" },
      });
    }

    const store = yield* ArtifactStore;
    const object = yield* store.get(team, hash);

    if (object === null) {
      return yield* new ApiError({
        status: 404,
        code: "not_found",
        message: "Artifact not found",
      });
    }

    const meta: ArtifactMetadata = object.customMetadata ?? {};

    const headers = {
      ...artifactHeaders(object.size, meta),
      "content-type": "application/octet-stream",
      "cache-control": cache.cacheControl,
    };

    const options = {
      status: 200,
      contentType: "application/octet-stream",
      contentLength: object.size,
      headers: { ...headers, "x-edge-cache": "MISS" },
    };

    if (!object.readable || !edgeCacheEnabled || object.size > MAX_EDGE_ARTIFACT_BYTES) {
      return HttpServerResponse.stream(object.body, options);
    }

    // Independent reads keep a fast cache fill from buffering a slow client's body.
    yield* waitUntil(
      Effect.gen(function* () {
        const copy = yield* store.get(team, hash);
        if (copy?.readable) {
          const copyHeaders = {
            ...artifactHeaders(copy.size, copy.customMetadata ?? {}),
            "content-type": "application/octet-stream",
            "cache-control": cache.cacheControl,
          };
          yield* cache.put(
            team,
            hash,
            new Response(copy.readable, { headers: copyHeaders }),
            generation,
          );
        }
      }).pipe(Effect.catch(() => Effect.void)),
    );

    return HttpServerResponse.raw(object.readable, options);
  });

  return ({ team, segment, scope }: CacheRequest<R>) =>
    download(team, segment!, scope.cacheGeneration);
};
