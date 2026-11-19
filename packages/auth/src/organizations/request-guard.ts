import { schema } from "@repo/db";
import { canDelegateOrganizationRole } from "../organization-access.ts";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import type { OrganizationContext } from "./context.ts";

/** Re-checks every native organization route against D1, lifecycle and delegation rules. */
export const organizationRequestGuard = ({
  readSession,
  db,
  record,
  event,
  activeOrg,
}: OrganizationContext) => ({
  matcher: (ctx: { path?: string }) => ctx.path?.startsWith("/organization/") === true,
  handler: createAuthMiddleware(async (ctx) => {
    if (
      [
        "/organization/invite-member",
        "/organization/accept-invitation",
        "/organization/add-member",
      ].includes(ctx.path)
    )
      throw new APIError("FORBIDDEN", { message: "Use signed organization invitations" });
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

    const body = z
      .object({
        organizationId: z.string().optional(),
        teamId: z.string().optional(),
        role: z.union([z.string(), z.array(z.string())]).optional(),
      })
      .passthrough()
      .parse(ctx.body ?? ctx.query ?? {});

    const [targetTeam] = body.teamId
      ? await db.select().from(schema.team).where(eq(schema.team.id, body.teamId))
      : [];

    const orgId =
      targetTeam?.organizationId ?? body.organizationId ?? live.session.activeOrganizationId;

    if (orgId) {
      await activeOrg(orgId);

      if (ctx.path === "/organization/update-member-role" && body.role) {
        const roles = (Array.isArray(body.role) ? body.role : [body.role]).flatMap((role) =>
          role.split(","),
        );

        for (const role of roles)
          if (!(await canDelegateOrganizationRole(db, orgId, live.user.id, role.trim())))
            throw new APIError("FORBIDDEN");
      }

      if (ctx.request?.method === "POST")
        await record(
          event(
            live.user,
            orgId,
            `org${ctx.path.replaceAll("/organization", "").replaceAll("/", ".")}.requested`,
            body.teamId ?? orgId,
          ),
        );
    }
  }),
});
