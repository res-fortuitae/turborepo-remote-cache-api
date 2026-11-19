import * as Effect from "effect/Effect";
import type { ApiDependencies, CacheRequest, Endpoint } from "../dependencies.ts";
import { HASH, type CachePath } from "../paths.ts";
import { ApiError, badRequest } from "../responses.ts";
import { downloadEndpoint } from "./download.ts";
import { eventsEndpoint } from "./events.ts";
import { headArtifact } from "./head.ts";
import { queryArtifacts } from "./query.ts";
import { statusEndpoint } from "./status.ts";
import { uploadEndpoint } from "./upload.ts";

/**
 * The cache API's endpoint handlers, and `resolve`, which picks the handler
 * for any path the cache API answers, including the 400 and 405 answers.
 */
export const makeEndpoints = <R>(deps: ApiDependencies<R>) => {
  const status = statusEndpoint(deps);
  const events = eventsEndpoint(deps);
  const download = downloadEndpoint(deps);
  const upload = uploadEndpoint(deps);

  /** `/v8/x/uploads/*`: the multipart upload protocol, when the deployment offers it. */
  const multipart = ({ scope, recheck }: CacheRequest<R>) =>
    deps.multipart
      ? deps.multipart(scope, recheck)
      : Effect.fail(
          new ApiError({ status: 404, code: "not_found", message: "Multipart is unavailable" }),
        );

  const invalidHash = () => Effect.fail(badRequest("Invalid artifact hash"));

  const methodNotAllowed = ({ method }: CacheRequest<R>) =>
    Effect.fail(
      new ApiError({
        status: 405,
        code: "method_not_allowed",
        message: `${method} not allowed`,
      }),
    );

  const resolve = (path: CachePath, method: string): Endpoint<R> => {
    if (path.multipart) return multipart;
    const { segment } = path;

    if (segment === undefined) {
      if (method === "POST") return queryArtifacts;
    } else if (segment === "status") {
      if (method === "GET") return status;
    } else if (segment === "events") {
      if (method === "POST") return events;
    } else {
      if (!HASH.test(segment)) return invalidHash;

      if (method === "HEAD") return headArtifact;

      if (method === "GET") return download;

      if (method === "PUT") return upload;
    }

    return methodNotAllowed;
  };

  return {
    status,
    query: queryArtifacts,
    events,
    head: headArtifact,
    download,
    upload,
    multipart,
    resolve,
  } satisfies Record<string, Endpoint<R> | typeof resolve>;
};
