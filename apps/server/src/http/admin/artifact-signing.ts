import { Conflict } from "@repo/api-spec";
import { Authorization, AuthorizationCeilings } from "@repo/authz";
import { ArtifactSigning } from "@repo/credentials";
import { InstanceSettingsRepo } from "@repo/db";
import { Effect } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { requireAdminProof } from "./admin-proof.ts";
import {
  findProject,
  principal,
  requireSettingsSession,
  settingsErrors,
  settingsEvent,
} from "./settings-access.ts";

/** A signing change: require signatures or not, or generate a new key. */
export type SigningChange = { readonly required: boolean } | "rotate";

/**
 * A project's signing keys and whether signatures are required, by the
 * project or the instance. With `change`, first apply it; every change needs
 * administrator proof, and requiring signatures needs a key.
 */
export const signingStatus = (
  request: HttpServerRequest.HttpServerRequest,
  projectId: string,
  change?: SigningChange,
) =>
  Effect.gen(function* () {
    const session = yield* requireSettingsSession(request);
    const project = yield* findProject("Signing.project", projectId);

    yield* (yield* Authorization).require(principal(session), "update", {
      orgId: project.orgId,
      projectId,
    });

    const signing = yield* ArtifactSigning;
    const policy = yield* (yield* InstanceSettingsRepo).policy(
      project.orgId,
      yield* AuthorizationCeilings,
    );
    const event = settingsEvent(request, session, {
      orgId: project.orgId,
      projectId,
      action: "artifact.signing.configure",
      target: { type: "project", id: projectId },
      metadata: {},
    });

    if (change !== undefined) {
      yield* requireAdminProof(project.orgId, session.user, session.session.id);

      if (change === "rotate") yield* signing.rotate(project.orgId, projectId, event);
      else {
        const status = yield* signing.status(projectId);

        if (change.required && status.keys.length === 0)
          return yield* new Conflict({
            message: "Generate a signing key before requiring signatures",
          });

        yield* signing.configure(projectId, change.required, event);
      }
    }

    return {
      ...(yield* signing.status(projectId)),
      instanceRequired: policy.requireArtifactSigning,
    };
  }).pipe(
    Effect.catchTag("ArtifactSigningError", () =>
      Effect.fail(
        new Conflict({
          message:
            "Signing operation unavailable; rotation is blocked while a previous key is in its 24-hour overlap",
        }),
      ),
    ),
    settingsErrors({
      denied: "Project admin access required",
      unavailable: "Signing settings unavailable",
    }),
  );
