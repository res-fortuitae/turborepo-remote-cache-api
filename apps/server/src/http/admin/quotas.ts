import { Quotas } from "@repo/artifacts";
import { BadRequest, type QuotaSettings } from "@repo/api-spec";
import { Authorization } from "@repo/authz";
import { Database, schema } from "@repo/db";
import { Effect } from "effect";
import { and, desc, eq } from "drizzle-orm";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { requireAdminProof } from "./admin-proof.ts";
import {
  findProject,
  principal,
  requireSettingsSession,
  settingsErrors,
  settingsEvent,
} from "./settings-access.ts";

/** Whose quotas a request reads or changes: a project's, or its whole org's. */
export interface QuotaTarget {
  readonly kind: "project" | "org";
  readonly id: string;
}

/**
 * A project's or org's quota status, with the signed-in user's quota alerts
 * for the org. With `input`, first replace the quota settings; that change
 * needs administrator proof and must stay within the org's storage ceiling.
 */
export const quotaReport = (
  request: HttpServerRequest.HttpServerRequest,
  target: QuotaTarget,
  input?: typeof QuotaSettings.Type,
) =>
  Effect.gen(function* () {
    const session = yield* requireSettingsSession(request);
    const project =
      target.kind === "project" ? yield* findProject("Quota.project", target.id) : undefined;
    const orgId = project?.orgId ?? target.id,
      projectId = project?.id ?? "";

    yield* (yield* Authorization).require(principal(session), "update", {
      orgId,
      ...(projectId ? { projectId } : {}),
    });

    const quotas = yield* Quotas;

    if (input) {
      const current = yield* quotas.config({ orgId, projectId });

      if (
        input.storageBytes !== null &&
        input.storageBytes > (projectId ? current.org.storageBytes : current.ceilingBytes)
      )
        return yield* new BadRequest({
          message: "Storage quota exceeds the effective organization ceiling",
        });

      yield* requireAdminProof(orgId, session.user, session.session.id);
      yield* quotas.configure(
        { orgId, projectId },
        input,
        settingsEvent(request, session, {
          orgId,
          projectId,
          action: "quota.configure",
          target: { type: projectId ? "project" : "org", id: projectId || orgId },
          metadata: {},
        }),
      );
    }

    const status = yield* quotas.status({ orgId, projectId });
    const notifications = yield* (yield* Database).query("Quota.notifications", (q) =>
      q
        .select()
        .from(schema.notification)
        .where(
          and(
            eq(schema.notification.userId, session.user.id),
            eq(schema.notification.kind, "quota"),
          ),
        )
        .orderBy(desc(schema.notification.createdAt))
        .limit(100),
    );

    return {
      ...status,
      notifications: notifications.filter((item) => item.id.includes(`:${orgId}:`)),
    };
  }).pipe(
    settingsErrors({
      denied: "Administrator access required",
      unavailable: "Quota settings unavailable",
    }),
  );
