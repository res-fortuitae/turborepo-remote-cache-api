import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArtifactStore, type ArtifactMetadata } from "@repo/artifacts/cache";
import type { CacheRequest } from "../dependencies.ts";
import { artifactHeaders } from "../responses.ts";

const head = Effect.fn("Api.head")(function* (team: string, hash: string) {
  const store = yield* ArtifactStore;
  const object = yield* store.head(team, hash.toLowerCase());

  if (object === null) return HttpServerResponse.empty({ status: 404 });
  const meta: ArtifactMetadata = object.customMetadata ?? {};

  return HttpServerResponse.empty({
    status: 200,
    headers: artifactHeaders(object.size, meta),
  });
});

/** `HEAD /v8/artifacts/:hash`: whether the artifact exists, with its headers. */
export const headArtifact = <R>({ team, segment }: CacheRequest<R>) => head(team, segment!);
