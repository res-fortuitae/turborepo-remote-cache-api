import { Api, BadRequest, Forbidden } from "@repo/api-spec";
import { Auth } from "@repo/auth";
import { CanonicalOrigin } from "@repo/deploy-config";
import { Projects, type ProjectActor } from "@repo/projects";
import { Effect, Layer, Schema, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { apiHandler, orInternalError } from "../api-errors.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

/** Web Request's text/json accessors do not honor Effect's MaxBodySize reference. */
export const readManagementJson = Effect.fn("Projects.readJson")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const decoder = new TextDecoder();
  let size = 0;

  const text = yield* Stream.runFoldEffect(
    request.stream,
    () => "",
    (text, chunk) => {
      size += chunk.byteLength;

      return size > 16_384
        ? Effect.fail(new BadRequest({ message: "Project request exceeds 16 KiB" }))
        : Effect.succeed(text + decoder.decode(chunk, { stream: true }));
    },
  ).pipe(Effect.mapError(() => new BadRequest({ message: "Invalid or oversized project body" })));

  return yield* decodeJson(text + decoder.decode()).pipe(
    Effect.mapError(() => new BadRequest({ message: "Invalid JSON body" })),
  );
});

/**
 * The signed-in user acting on projects, for authorization and audit.
 *
 * Discovery (listing and reading projects, used by CLI linking) accepts a
 * session that other management requires to be fresh. Every mutation must
 * come from the dashboard's own origin.
 */
const requireActor = Effect.fn("Projects.requireActor")(function* (
  request: HttpServerRequest.HttpServerRequest,
  discovery = false,
) {
  const session = yield* (yield* Auth).requireFreshSession(new Headers(request.headers), discovery);

  if (request.method !== "GET" && request.headers.origin !== (yield* CanonicalOrigin))
    return yield* new Forbidden({ message: "A matching Origin header is required" });

  const actor: ProjectActor = {
    userId: session.user.id,
    sessionId: session.session.id,
    display: session.user.name,
    requestId: crypto.randomUUID(),
    ip: request.headers["cf-connecting-ip"] ?? "",
    userAgent: request.headers["user-agent"] ?? "",
  };

  return { actor, projects: yield* Projects };
});

/** The project management API: projects, grants and OIDC trust policies. */
export const projectsGroup = <E, R>(layer: Layer.Layer<Auth | Projects, E, R>) =>
  HttpApiBuilder.group(Api, "admin", (handlers) => {
    const serve = apiHandler(layer, orInternalError("Project management is unavailable"));

    return handlers
      .handle("listProjects", ({ request, params, query }) =>
        serve(
          Effect.flatMap(requireActor(request, true), ({ actor, projects }) =>
            projects.list(actor, params.id, query),
          ),
        ),
      )
      .handle("createProject", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.create(actor, params.id, payload),
          ),
        ),
      )
      .handle("getProject", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request, true), ({ actor, projects }) =>
            projects.get(actor, params.id),
          ),
        ),
      )
      .handle("getProjectStorage", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.storage(actor, params.id),
          ),
        ),
      )
      .handle("updateProject", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.update(actor, params.id, payload),
          ),
        ),
      )
      .handle("deleteProject", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.delete(actor, params.id, payload.confirmation),
          ),
        ),
      )
      .handle("getAccessDirectory", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.accessDirectory(actor, params.id),
          ),
        ),
      )
      .handle("listGrants", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.listGrants(actor, params.id),
          ),
        ),
      )
      .handle("addGrant", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.addGrant(actor, params.id, payload),
          ),
        ),
      )
      .handle("removeGrant", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.removeGrant(actor, params.id, params.principalType, params.principalId),
          ),
        ),
      )
      .handle("listTrustPolicies", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.listTrustPolicies(actor, params.id),
          ),
        ),
      )
      .handle("testTrustPolicies", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.testTrustPolicies(actor, params.id, payload),
          ),
        ),
      )
      .handle("createTrustPolicy", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.saveTrustPolicy(actor, params.id, payload),
          ),
        ),
      )
      .handle("updateTrustPolicy", ({ request, params, payload }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.saveTrustPolicy(actor, params.id, payload, params.policyId),
          ),
        ),
      )
      .handle("deleteTrustPolicy", ({ request, params }) =>
        serve(
          Effect.flatMap(requireActor(request), ({ actor, projects }) =>
            projects.deleteTrustPolicy(actor, params.id, params.policyId),
          ),
        ),
      );
  });
