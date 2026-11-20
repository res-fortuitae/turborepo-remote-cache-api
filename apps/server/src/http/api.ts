import {
  AdminApi,
  AnalyticsApi,
  AuditApi,
  DeveloperTokenApi,
  InstanceApi,
  ProjectSettingsApi,
} from "@repo/api-spec";
import * as Effect from "effect/Effect";
import { HttpApi, HttpApiBuilder, type HttpApiGroup } from "effect/http-api";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { ApiAuthorizationLive } from "./middleware/api-authorization.ts";

/**
 * The `@repo/api-spec` groups this Worker serves through `HttpApi`.
 *
 * Every contract group except the Turborepo cache API, which the Worker serves
 * as plain `HttpRouter` routes so artifact bodies stream with Turbo's exact
 * headers (see `makeHttpApp`), and the OIDC exchange, which is served as
 * routes of its own so its per-IP limit runs before the body is read (see
 * `exchangeRoutes`). The API id matches the contract's, so group
 * implementations built against the full contract serve this subset.
 */
export const ServerApi = HttpApi.make("RemoteCache").add(
  AuditApi,
  AnalyticsApi,

  DeveloperTokenApi,
  InstanceApi,
  AdminApi,
  ProjectSettingsApi,
);

/** API responses are per-user and must never be cached, errors included. */
const NoStore = HttpRouter.middleware((response) =>
  Effect.map(response, HttpServerResponse.setHeader("cache-control", "no-store")),
).layer;

/** What every API route is built with: the contract's middleware, platform services and no-store. */
export const apiRouteServices = Layer.mergeAll(
  ApiAuthorizationLive,
  HttpServer.layerServices,
  NoStore,
);

/** Register an API's groups on the router with the contract's middleware. */
export const apiRoutes = <Id extends string, Groups extends HttpApiGroup.Constraint, E, R>(
  api: HttpApi.HttpApi<Id, Groups>,
  groups: Layer.Layer<HttpApiGroup.ToService<Id, Groups>, E, R>,
) => HttpApiBuilder.layer(api).pipe(Layer.provide(groups), Layer.provide(apiRouteServices));

/** Matches `path` against an endpoint path such as `/orgs/:id/audit`. */
const pathPattern = (path: string) =>
  new RegExp(
    `^${path
      .split("/")
      .map((segment) =>
        segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("/")}/?$`,
  );

/**
 * The methods an API serves for a path, to answer a known path requested with
 * another method with 405 rather than falling through to another handler.
 */
export const allowedMethods = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
) => {
  const endpoints: Array<{ readonly method: string; readonly pattern: RegExp }> = [];

  HttpApi.reflect(api, {
    onGroup: () => {},
    onEndpoint: ({ endpoint }) => {
      endpoints.push({ method: endpoint.method, pattern: pathPattern(endpoint.path) });
    },
  });

  return (pathname: string) => [
    ...new Set(
      endpoints
        .filter((endpoint) => endpoint.pattern.test(pathname))
        .map((endpoint) => endpoint.method),
    ),
  ];
};
