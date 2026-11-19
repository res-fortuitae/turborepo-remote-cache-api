import { Api } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

type Handler<R> = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, R>;

/**
 * The instance API. Each handler is raw: health answers 503 with its report,
 * and each endpoint applies its own rate limit and authentication before
 * anything else.
 */
export const instanceGroup = <HR, CR, SR>(handlers: {
  readonly health: Handler<HR>;
  readonly capabilities: Handler<CR>;
  readonly selftest: Handler<SR>;
}) =>
  HttpApiBuilder.group(Api, "instance", (group) =>
    group
      // Each handler answers its own failures; what is left is a serialization defect.
      .handleRaw("health", () => Effect.orDie(handlers.health))
      .handleRaw("capabilities", () => Effect.orDie(handlers.capabilities))
      .handleRaw("selftest", () => Effect.orDie(handlers.selftest)),
  );
