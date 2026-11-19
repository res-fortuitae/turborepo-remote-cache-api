import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArtifactStore, type ArtifactMetadata } from "@repo/artifacts/cache";
import { ArtifactQueryRequest } from "@repo/api-spec";
import type { CacheRequest } from "../dependencies.ts";
import { HASH } from "../paths.ts";
import { readArtifactJson } from "../request-body.ts";
import { badRequest } from "../responses.ts";

interface ArtifactQueryMetadata {
  size: number;
  taskDurationMs: number;
  tag?: string;
}

const decodeQuery = Schema.decodeUnknownEffect(ArtifactQueryRequest);

const query = Effect.fn("Api.query")(function* (team: string, maxHashes: number) {
  const { hashes } = yield* decodeQuery(yield* readArtifactJson(100_000)).pipe(
    Effect.mapError(() => badRequest("Invalid request body")),
  );

  if (hashes.length > maxHashes)
    return yield* badRequest(`At most ${maxHashes} hashes are allowed`);

  const entries = yield* Effect.forEach(
    hashes,
    (hash) =>
      Effect.gen(function* () {
        if (!HASH.test(hash)) {
          return [hash, { error: { message: "Invalid hash" } }] as const;
        }

        const store = yield* ArtifactStore;
        const object = yield* store.head(team, hash.toLowerCase());

        if (object === null) return [hash, null] as const;
        const meta: ArtifactMetadata = object.customMetadata ?? {};

        const metadata: ArtifactQueryMetadata = {
          size: object.size,
          taskDurationMs: Number(meta.duration ?? 0),
        };

        if (meta.tag) metadata.tag = meta.tag;

        return [hash, metadata] as const;
      }),
    { concurrency: 16 },
  );

  return yield* HttpServerResponse.json(Object.fromEntries(entries));
});

/** `POST /v8/artifacts`: size, duration and tag of each requested hash. */
export const queryArtifacts = <R>({ team, scope }: CacheRequest<R>) =>
  query(team, scope.maxQueryHashes ?? 100);
