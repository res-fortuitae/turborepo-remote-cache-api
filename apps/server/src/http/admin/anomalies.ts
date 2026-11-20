import type { AnomalySettingsRequest } from "@repo/api-spec";
import { Anomalies } from "@repo/artifacts";
import { Authorization } from "@repo/authz";
import { Database, schema } from "@repo/db";
import { Effect } from "effect";
import { desc, eq } from "drizzle-orm";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { requireAdminProof } from "./admin-proof.ts";
import {
  findProject,
  principal,
  requireSettingsSession,
  settingsErrors,
  settingsEvent,
} from "./settings-access.ts";

/**
 * A project's anomaly settings, write fence and latest incidents. With
 * `input`, first apply new settings, which needs administrator proof;
 * `input.resume` lifts an active fence.
 */
export const anomalyReport = (
  request: HttpServerRequest.HttpServerRequest,
  projectId: string,
  input?: typeof AnomalySettingsRequest.Type,
) =>
  Effect.gen(function* () {
    const session = yield* requireSettingsSession(request);
    const project = yield* findProject("Anomaly.project", projectId);

    yield* (yield* Authorization).require(principal(session), "update", {
      orgId: project.orgId,
      projectId,
    });

    const anomalies = yield* Anomalies;

    if (input) {
      yield* requireAdminProof(project.orgId, session.user, session.session.id);

      const { resume, ...config } = input;

      yield* anomalies.configure(
        projectId,
        config,
        settingsEvent(request, session, {
          orgId: project.orgId,
          projectId,
          action: "security.anomaly.configure",
          target: { type: "project", id: projectId },
          metadata: { ...input },
        }),
        resume,
      );
    }

    const incidents = yield* (yield* Database).query("Anomaly.incidents", (q) =>
      q
        .select()
        .from(schema.anomalyIncident)
        .where(eq(schema.anomalyIncident.projectId, projectId))
        .orderBy(desc(schema.anomalyIncident.createdAt))
        .limit(100),
    );

    return {
      config: yield* anomalies.config(projectId),
      blocked: yield* anomalies.blocked(projectId),
      incidents,
    };
  }).pipe(
    settingsErrors({
      denied: "Administrator access required",
      unavailable: "Anomaly settings unavailable",
    }),
  );
