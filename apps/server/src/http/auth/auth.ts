import { Auth } from "@repo/auth";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const internalError = HttpServerResponse.json(
  { code: "internal_error", message: "Authentication is unavailable" },
  { status: 500 },
);

/**
 * Serves Better Auth at `/api/auth/*`. The layer is built per request,
 * because the Worker resolves its D1 and KV bindings per request.
 */
export const authRoute = <E, R>(layer: Layer.Layer<Auth, E, R>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    const auth = yield* Auth;

    return HttpServerResponse.fromWeb(yield* auth.handler(web));
  }).pipe(
    Effect.provide(layer),
    // A generic layer error defeats `catchTags` inference.
    // oxlint-disable-next-line t3code/prefer-catch-tags
    Effect.catchTag("RequestParseError", () =>
      HttpServerResponse.json({ code: "bad_request", message: "Invalid request" }, { status: 400 }),
    ),
    Effect.catch((error) =>
      Effect.flatMap(Effect.logError("Auth request failed", error), () => internalError),
    ),
  );

/**
 * Better Auth owns every method under `/api/auth`. With the router's optional
 * trailing slash, this route also matches `/api/auth` itself.
 */
export const authRoutes = <E, R>(layer: Layer.Layer<Auth, E, R>) =>
  HttpRouter.add("*", "/api/auth/*", authRoute(layer));
