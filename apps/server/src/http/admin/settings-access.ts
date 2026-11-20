import { Forbidden, NotFound, ServiceUnavailable, Unauthorized } from "@repo/api-spec";
import type { AuditInput } from "@repo/audit";
import { Auth, AuthError, Unauthenticated } from "@repo/auth";
import { AuthzError } from "@repo/authz";
import { Database, schema } from "@repo/db";
import { CanonicalOrigin } from "@repo/deploy-config";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

type Session = Effect.Success<ReturnType<(typeof Auth.Service)["requireFreshSession"]>>;

/** Every settings change must come from the dashboard's own origin. */
export const requireSameOrigin = Effect.fn("Settings.requireSameOrigin")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  if (request.method !== "GET" && request.headers.origin !== (yield* CanonicalOrigin))
    return yield* new Forbidden({ message: "A matching Origin header is required" });
});

/** The fresh, non-impersonated session behind a settings request, from the dashboard's origin. */
export const requireSettingsSession = Effect.fn("Settings.requireSession")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const session = yield* (yield* Auth).requireFreshSession(new Headers(request.headers));

  if (session.session.impersonatedBy)
    return yield* new Forbidden({ message: "Impersonated sessions cannot manage settings" });

  yield* requireSameOrigin(request);

  return session;
});

/** The project a settings request names, by ID. */
export const findProject = Effect.fn("Settings.findProject")(function* (
  label: string,
  projectId: string,
) {
  const [project] = yield* (yield* Database).query(label, (q) =>
    q.select().from(schema.project).where(eq(schema.project.id, projectId)),
  );

  if (!project) return yield* new NotFound({ message: "Project not found" });

  return project;
});

export const principal = (session: Session) => ({
  userId: session.user.id,
  sessionId: session.session.id,
});

/** The audit entry for a settings change by the signed-in user. */
export const settingsEvent = (
  request: HttpServerRequest.HttpServerRequest,
  session: Session,
  event: Pick<AuditInput, "orgId" | "projectId" | "action" | "target" | "metadata">,
): AuditInput => ({
  scope: "org",
  orgId: event.orgId,
  ...(event.projectId ? { projectId: event.projectId } : {}),
  actor: { type: "user", id: session.user.id, display: session.user.name },
  action: event.action,
  target: event.target,
  outcome: "allow",
  ip: request.headers["cf-connecting-ip"] ?? "",
  userAgent: request.headers["user-agent"] ?? "",
  requestId: crypto.randomUUID(),
  metadata: event.metadata,
});

/**
 * Answer authentication and authorization failures with an area's messages:
 * no session is 401, a denied permission is 403 with `denied`, and an
 * authentication outage is 503 with `unavailable`.
 */
export const settingsErrors =
  (messages: { readonly denied: string; readonly unavailable: string }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (error) =>
      error instanceof Unauthenticated
        ? new Unauthorized({ message: "Sign in required" })
        : error instanceof AuthzError
          ? new Forbidden({ message: messages.denied })
          : error instanceof AuthError
            ? new ServiceUnavailable({ message: messages.unavailable })
            : error,
    );
