import { Api, Forbidden, NotFound } from "@repo/api-spec";
import type {
  AnalyticsDrilldownParams,
  AnalyticsQuery as AnalyticsQueryParams,
} from "@repo/api-spec";
import { AnalyticsDrilldowns, AnalyticsQuery } from "@repo/analytics";
import { Auth } from "@repo/auth";
import { Authorization } from "@repo/authz";
import { ProjectRepo } from "@repo/db";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { apiErrors, orUnavailable } from "../api-errors.ts";

/** What a request reads: the whole instance, an org, or one project of an org. */
type Scope =
  | { readonly kind: "instance" }
  | { readonly kind: "org"; readonly orgId: string }
  | { readonly kind: "project"; readonly projectId: string };

/** The org, and for project scopes the project, a request reads. */
interface Tenant {
  readonly orgId: string;
  readonly projectId?: string;
}

const locateProject = Effect.fn("Analytics.locateProject")(function* (projectId: string) {
  const project = yield* (yield* ProjectRepo).locate(projectId);

  if (!project) return yield* new NotFound({ message: "Project not found" });

  return { orgId: project.orgId, projectId: project.id };
});

/**
 * Require a fresh, live session, then resolve the scope and check it:
 * tenant scopes need `analytics:read`, the instance needs an audit role.
 * The session comes first, so anonymous callers learn nothing about projects.
 */
const requireAnalyticsAccess = Effect.fn("Analytics.requireAccess")(function* (
  request: HttpServerRequest.HttpServerRequest,
  scope: Scope,
) {
  const session = yield* (yield* Auth).requireFreshSession(new Headers(request.headers));

  if (session.user.banned || session.session.impersonatedBy)
    return yield* new Forbidden({ message: "A live, non-impersonated session is required" });

  if (scope.kind === "instance") {
    if (!["auditor", "admin", "owner"].includes(session.user.role ?? "member"))
      return yield* new Forbidden({ message: "Instance analytics role required" });

    return undefined;
  }

  const tenant: Tenant =
    scope.kind === "org" ? { orgId: scope.orgId } : yield* locateProject(scope.projectId);

  yield* (yield* Authorization).require(
    { userId: session.user.id, sessionId: session.session.id },
    "analytics:read",
    tenant,
  );

  return tenant;
});

const readUsage = Effect.fn("Analytics.readUsage")(function* (
  request: HttpServerRequest.HttpServerRequest,
  scope: Scope,
  query: typeof AnalyticsQueryParams.Type,
) {
  const tenant = yield* requireAnalyticsAccess(request, scope);

  return yield* (yield* AnalyticsQuery).read(tenant ?? {}, query);
});

const readDrilldown = Effect.fn("Analytics.readDrilldown")(function* (
  request: HttpServerRequest.HttpServerRequest,
  projectId: string,
  query: typeof AnalyticsDrilldownParams.Type,
) {
  const project = yield* requireAnalyticsAccess(request, { kind: "project", projectId });

  // A project scope always resolves to its org and project.
  if (project?.projectId === undefined)
    return yield* new NotFound({ message: "Project not found" });

  return yield* (yield* AnalyticsDrilldowns).read(
    { orgId: project.orgId, projectId: project.projectId },
    query,
  );
});

/** The analytics API: usage for the instance, an org or a project, and project drill-downs. */
export const analyticsGroup = <E, R>(
  layer: Layer.Layer<
    Auth | Authorization | ProjectRepo | AnalyticsQuery | AnalyticsDrilldowns,
    E,
    R
  >,
) =>
  HttpApiBuilder.group(Api, "analytics", (handlers) => {
    const serve = <A, E2, R2>(effect: Effect.Effect<A, E2, R2>) =>
      effect.pipe(
        apiErrors,
        Effect.provide(layer),
        orUnavailable("Analytics unavailable; retry later"),
      );

    return handlers
      .handle("instance", ({ request, query }) =>
        serve(readUsage(request, { kind: "instance" }, query)),
      )
      .handle("org", ({ request, params, query }) =>
        serve(readUsage(request, { kind: "org", orgId: params.id }, query)),
      )
      .handle("project", ({ request, params, query }) =>
        serve(readUsage(request, { kind: "project", projectId: params.id }, query)),
      )
      .handle("drilldown", ({ request, params, query }) =>
        serve(readDrilldown(request, params.id, query)),
      );
  });
