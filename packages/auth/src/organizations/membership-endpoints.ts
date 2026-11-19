import { schema } from "@repo/db";
import {
  effectiveOrganizationPermissions,
  hasOrganizationPermission,
} from "../organization-access.ts";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { OrganizationContext } from "./context.ts";

/** Caller permissions, ownership transfer and group composition. */
export const membershipEndpoints = ({
  db,
  record,
  event,
  activeOrg,
  fresh,
}: OrganizationContext) => ({
  myOrganizationPermissions: createAuthEndpoint(
    "/organization/my-permissions",
    { method: "GET", use: [fresh], query: z.object({ organizationId: z.string() }) },
    async (ctx) => {
      await activeOrg(ctx.query.organizationId);
      const own = await effectiveOrganizationPermissions(
        db,
        ctx.query.organizationId,
        ctx.context.session.user.id,
      );
      if (!own) throw new APIError("FORBIDDEN");
      return ctx.json(own);
    },
  ),
  transferOrganizationOwnership: createAuthEndpoint(
    "/organization/transfer-ownership",
    {
      method: "POST",
      use: [fresh],
      body: z.object({ organizationId: z.string(), newOwnerId: z.string() }),
    },
    async (ctx) => {
      const orgId = ctx.body.organizationId;
      await activeOrg(orgId);

      if (
        !(await hasOrganizationPermission(
          db,
          orgId,
          ctx.context.session.user.id,
          "organization",
          "transfer",
        ))
      )
        throw new APIError("FORBIDDEN");

      const [lead] = await db
        .select()
        .from(schema.member)
        .innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
        .where(
          and(
            eq(schema.member.organizationId, orgId),
            eq(schema.member.userId, ctx.body.newOwnerId),
          ),
        );

      if (!lead || lead.user.banned)
        throw new APIError("BAD_REQUEST", {
          message: "New owner must be an active org member",
        });
      await record(
        event(ctx.context.session.user, orgId, "org.ownership.transferred", ctx.body.newOwnerId),
        (db) => [
          db
            .update(schema.member)
            .set({ role: "admin" })
            .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.role, "owner"))),
          db
            .update(schema.member)
            .set({ role: "owner" })
            .where(
              and(
                eq(schema.member.organizationId, orgId),
                eq(schema.member.userId, ctx.body.newOwnerId),
              ),
            ),
        ],
      );

      return ctx.json({ success: true });
    },
  ),
  // Native list-team-members only answers members of that team; administrators
  // and access explanations need group composition for any group in the org.
  listOrganizationGroupMembers: createAuthEndpoint(
    "/organization/group-members",
    {
      method: "GET",
      use: [fresh],
      query: z.object({ organizationId: z.string(), teamId: z.string() }),
    },
    async (ctx) => {
      const { organizationId, teamId } = ctx.query;
      await activeOrg(organizationId);
      const [caller] = await db
        .select()
        .from(schema.member)
        .where(
          and(
            eq(schema.member.organizationId, organizationId),
            eq(schema.member.userId, ctx.context.session.user.id),
          ),
        );

      if (!caller) throw new APIError("FORBIDDEN");
      const [group] = await db
        .select()
        .from(schema.team)
        .where(and(eq(schema.team.id, teamId), eq(schema.team.organizationId, organizationId)));

      if (!group) throw new APIError("NOT_FOUND");

      return ctx.json(
        await db
          .select({
            id: schema.teamMember.id,
            teamId: schema.teamMember.teamId,
            userId: schema.teamMember.userId,
          })
          .from(schema.teamMember)
          .where(eq(schema.teamMember.teamId, teamId)),
      );
    },
  ),
});
