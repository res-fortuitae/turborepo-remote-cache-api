import {
  IncidentPurge,
  PurgeError,
  type PurgeFilter,
  type PurgeJob,
  purgeSummary,
} from "@repo/artifacts";
import { Conflict, Forbidden, NotFound, ServiceUnavailable, Unauthorized } from "@repo/api-spec";
import { Auth, AuthError, Unauthenticated } from "@repo/auth";
import { Authorization, AuthzError } from "@repo/authz";
import { ProjectRepo } from "@repo/db";
import { Effect } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { requireAdminProof } from "./admin-proof.ts";
import { requireSameOrigin } from "./settings-access.ts";

type Purges = typeof IncidentPurge.Service;

interface PurgeProject {
  readonly orgId: string;
  readonly projectId: string;
  readonly userId: string;
}

/**
 * Run a purge action for the project `projectRef` names: the signed-in user
 * must administer it, and every change needs administrator proof.
 */
const purgeAction = (
  request: HttpServerRequest.HttpServerRequest,
  projectRef: string,
  action: (purges: Purges, project: PurgeProject) => Effect.Effect<PurgeJob, PurgeError>,
) =>
  Effect.gen(function* () {
    const session = yield* (yield* Auth).requireFreshSession(new Headers(request.headers));

    yield* requireSameOrigin(request);

    const project = yield* (yield* ProjectRepo).locate(projectRef);

    if (!project) return yield* new NotFound({ message: "Project not found" });

    yield* (yield* Authorization).require(
      { userId: session.user.id, sessionId: session.session.id },
      "update",
      { orgId: project.orgId, projectId: project.id },
    );

    if (request.method !== "GET")
      yield* requireAdminProof(project.orgId, session.user, session.session.id);

    const job = yield* action(yield* IncidentPurge, {
      orgId: project.orgId,
      projectId: project.id,
      userId: session.user.id,
    });

    return purgeSummary(job);
  }).pipe(
    Effect.mapError((error) =>
      error instanceof Unauthenticated
        ? new Unauthorized({ message: "A live session is required" })
        : error instanceof AuthError
          ? new Unauthorized({ message: "Authentication failed" })
          : error instanceof AuthzError
            ? error.reason === "unavailable"
              ? new ServiceUnavailable({ message: "Permission denied" })
              : new Forbidden({ message: "Permission denied" })
            : error instanceof PurgeError
              ? error.message.includes("unavailable")
                ? new ServiceUnavailable({ message: error.message })
                : new Conflict({ message: error.message })
              : error,
    ),
  );

/** Start a dry run that counts what `filter` would purge. */
export const startPurge = (
  request: HttpServerRequest.HttpServerRequest,
  projectRef: string,
  filter: PurgeFilter,
) =>
  purgeAction(request, projectRef, (purges, project) =>
    purges.preview(project.orgId, project.projectId, project.userId, filter),
  );

/** A purge job's progress. */
export const getPurge = (
  request: HttpServerRequest.HttpServerRequest,
  projectRef: string,
  jobId: string,
) =>
  purgeAction(request, projectRef, (purges, project) =>
    purges.get(project.orgId, project.projectId, jobId),
  );

/** Queue a finished dry run's artifacts for permanent deletion. */
export const confirmPurge = (
  request: HttpServerRequest.HttpServerRequest,
  projectRef: string,
  jobId: string,
) =>
  purgeAction(request, projectRef, (purges, project) =>
    purges.confirm(project.orgId, project.projectId, jobId, project.userId),
  );
