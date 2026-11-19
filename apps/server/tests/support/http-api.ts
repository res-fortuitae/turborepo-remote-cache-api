import { Effect } from "effect";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { apiApp, serveRoutes } from "../../src/http/app.ts";

const notFound = HttpServerResponse.json(
  { code: "not_found", message: "Not found" },
  { status: 404 },
);

/**
 * Serve API groups exactly as the Worker does (routing, contract middleware,
 * 405 rule, security headers) and return a function that sends one request.
 */
export const apiClient = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
  E,
  R,
  XE = never,
  XR = never,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  groups: Layer.Layer<HttpApiGroup.ToService<Id, Groups>, E, R>,
  extraRoutes?: Layer.Layer<never, XE, XR>,
) =>
  Effect.map(
    serveRoutes(Layer.mergeAll(apiApp(api, groups, notFound), extraRoutes ?? Layer.empty)),
    (handle) => (request: Request) =>
      handle.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(request),
        ),
        Effect.scoped,
        Effect.map(HttpServerResponse.toWeb),
      ),
  );
