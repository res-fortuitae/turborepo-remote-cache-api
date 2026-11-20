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
  CId extends string = never,
  CGroups extends HttpApiGroup.Constraint = never,
  CE = never,
  CR = never,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  groups: Layer.Layer<HttpApiGroup.ToService<Id, Groups>, E, R>,
  options: {
    /** Routes outside the contract, such as the JWKS. */
    readonly extraRoutes?: Layer.Layer<never, XE, XR>;
    /** Contract endpoints served as routes of their own, such as the OIDC exchange. */
    readonly contract?: {
      readonly api: HttpApi.HttpApi<CId, CGroups>;
      readonly routes: Layer.Layer<never, CE, CR>;
    };
  } = {},
) =>
  Effect.map(
    serveRoutes(
      Layer.mergeAll(
        apiApp(api, groups, notFound, options.contract),
        options.extraRoutes ?? Layer.empty,
      ),
    ),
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
