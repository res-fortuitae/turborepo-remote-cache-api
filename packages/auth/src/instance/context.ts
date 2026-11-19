import type { SessionReader } from "../session-reader.ts";
import type { AuditLogService, AuditInput } from "@repo/audit";
import {
  schema,
  type DatabaseDrizzle,
  type DatabaseQueries,
  type DatabaseStatement,
} from "@repo/db";
import type { AuthSettings } from "@repo/deploy-config";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, eq, gt } from "drizzle-orm";
import * as Effect from "effect/Effect";

import { requirePasskeyProof } from "../passkey-proof.ts";
import { readInstancePolicy } from "./policy.ts";

/** The instance-admin guard and audit helpers shared by the instance endpoints. */
export const instanceContext = (
  readSession: SessionReader,
  db: DatabaseDrizzle,
  config: AuthSettings,
  audit?: AuditLogService,
) => {
  const commit = async (
    input: AuditInput,
    change: (db: DatabaseQueries) => readonly DatabaseStatement[],
  ) => {
    if (audit === undefined)
      throw new APIError("SERVICE_UNAVAILABLE", { message: "Audit logging unavailable" });

    return Effect.runPromise(audit.commit(input, change));
  };

  const guard = createAuthMiddleware(async (ctx) => {
    const cached = await readSession(ctx.headers);

    if (!cached) throw new APIError("UNAUTHORIZED");

    const [live] = await db
      .select({ user: schema.user, session: schema.session })
      .from(schema.session)
      .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
      .where(
        and(
          eq(schema.session.token, cached.session.token),
          gt(schema.session.expiresAt, new Date()),
        ),
      );

    if (!live || live.user.banned || live.session.impersonatedBy) throw new APIError("FORBIDDEN");

    if (
      live.user.role !== "owner" &&
      live.user.role !== "admin" &&
      !(ctx.path === "/instance/orgs" && live.user.role === "auditor")
    )
      throw new APIError("FORBIDDEN");

    if (
      ctx.method === "POST" &&
      ctx.path !== "/instance/orgs/leave" &&
      (await readInstancePolicy(db, config)).requirePasskeyForAdmins
    )
      await requirePasskeyProof(db, live.session.id, live.user.id);

    return { session: live };
  });

  const event = (
    user: { id: string; name: string },
    action: string,
    target: string,
    reason?: string,
  ): AuditInput => ({
    scope: "instance",
    actor: { type: "instanceAdmin", id: user.id, display: user.name },
    action,
    target: { type: "instance", id: target },
    outcome: "allow",
    reason,
    ip: "",
    userAgent: "",
    requestId: crypto.randomUUID(),
    metadata: {},
  });

  return { readSession, db, config, commit, guard, event };
};

export type InstanceContext = ReturnType<typeof instanceContext>;
