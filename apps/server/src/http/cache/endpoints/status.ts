import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { ApiDependencies, CacheRequest } from "../dependencies.ts";

/** `GET /v8/artifacts/status`: caching status, `over_limit` once the project's quota is spent. */
export const statusEndpoint = <R>({ overQuota }: ApiDependencies<R>) => {
  const status = HttpServerResponse.json({ status: "enabled" });

  return ({ scope }: CacheRequest<R>) =>
    Effect.gen(function* () {
      return overQuota
        ? yield* HttpServerResponse.json({
            status: (yield* overQuota(scope)) ? "over_limit" : "enabled",
          })
        : yield* status;
    });
};
