import { schema } from "@repo/db";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import { requirePasskeyProof } from "../passkey-proof.ts";
import type { InstanceContext } from "./context.ts";
import { readInstancePolicy } from "./policy.ts";

/** Restricts Better Auth's native admin routes to the instance policy. */
export const adminRequestGuard = ({ readSession, db, config }: InstanceContext) => ({
  matcher: (ctx: { path?: string }) => ctx.path?.startsWith("/admin/") === true,
  handler: createAuthMiddleware(async (ctx) => {
    // Re-check D1 even when the plugin is called through its native HTTP API.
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

    if (ctx.path === "/admin/stop-impersonating" && live?.session.impersonatedBy) return;

    if (!live || live.user.banned || live.session.impersonatedBy) throw new APIError("FORBIDDEN");

    const read = [
      "/admin/list-users",
      "/admin/get-user",
      "/admin/list-user-sessions",
      "/admin/has-permission",
    ].includes(ctx.path);

    if (read) return;

    if ((await readInstancePolicy(db, config)).requirePasskeyForAdmins)
      await requirePasskeyProof(db, live.session.id, live.user.id);

    if (live.user.role !== "owner" && live.user.role !== "admin") throw new APIError("FORBIDDEN");

    if (
      [
        "/admin/set-role",
        "/admin/create-user",
        "/admin/update-user",
        "/admin/set-user-password",
        "/admin/remove-user",
      ].includes(ctx.path)
    )
      throw new APIError("FORBIDDEN", { message: "Use the instance policy endpoints" });

    const body = z
      .object({
        userId: z.string().optional(),
        reason: z.string().trim().min(1).max(1000).optional(),
      })
      .parse(ctx.body ?? {});

    const [target] = body.userId
      ? await db.select().from(schema.user).where(eq(schema.user.id, body.userId))
      : [];

    if (target?.role === "owner" && ctx.path !== "/admin/unban-user")
      throw new APIError("FORBIDDEN", { message: "Demote owners before deactivation" });

    if (ctx.path === "/admin/impersonate-user" && (live.user.role !== "owner" || !body.reason))
      throw new APIError("FORBIDDEN", { message: "Owner and reason required" });
    // The audited database adapter records intent and confirmation for native admin writes.
  }),
});
