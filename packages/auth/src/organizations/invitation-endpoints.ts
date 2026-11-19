import { schema } from "@repo/db";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { signInviteLink, verifyInviteLink } from "../invite-link.ts";
import type { OrganizationContext } from "./context.ts";

/** Reissuing signed invitation links and atomically claiming them. */
export const invitationEndpoints = ({
  db,
  config,
  record,
  event,
  activeOrg,
  fresh,
  adminMember,
  recipientEligible,
}: OrganizationContext) => ({
  organizationInvitationLink: createAuthEndpoint(
    "/organization/invitation-link",
    { method: "POST", use: [fresh], body: z.object({ invitationId: z.string() }) },
    async (ctx) => {
      const [invitation] = await db
        .select()
        .from(schema.invitation)
        .where(eq(schema.invitation.id, ctx.body.invitationId));

      if (
        !invitation ||
        invitation.status !== "pending" ||
        invitation.expiresAt.getTime() <= Date.now()
      )
        throw new APIError("NOT_FOUND");
      await adminMember(invitation.organizationId, ctx.context.session.user.id);

      return ctx.json({
        url: await signInviteLink(config, invitation.id, invitation.expiresAt),
      });
    },
  ),
  acceptSignedOrganizationInvitation: createAuthEndpoint(
    "/organization/accept-signed-invitation",
    {
      method: "POST",
      use: [fresh],
      body: z.object({ invitationId: z.string(), signature: z.string() }),
    },
    async (ctx) => {
      const user = ctx.context.session.user;

      const [invitation] = await db
        .select()
        .from(schema.invitation)
        .where(eq(schema.invitation.id, ctx.body.invitationId));

      if (
        !invitation ||
        invitation.status !== "pending" ||
        !user.emailVerified ||
        invitation.email.toLowerCase() !== user.email.toLowerCase()
      )
        throw new APIError("FORBIDDEN");
      await activeOrg(invitation.organizationId);
      await recipientEligible(user.id, user.email, invitation.organizationId);

      if (
        !(await verifyInviteLink(config, invitation.id, invitation.expiresAt, ctx.body.signature))
      )
        throw new APIError("FORBIDDEN");
      const nonce = crypto.randomUUID();
      const memberId = crypto.randomUUID();
      await record(
        event(user, invitation.organizationId, "org.invitation.accepted", invitation.id),
        (db) => [
          db.insert(schema.invitationClaim).select(
            db
              .select({
                invitationId: schema.invitation.id,
                nonce: sql<string>`${nonce}`.as("nonce"),
              })
              .from(schema.invitation)
              .where(
                and(
                  eq(schema.invitation.id, invitation.id),
                  eq(schema.invitation.status, "pending"),
                  gt(schema.invitation.expiresAt, new Date()),
                ),
              ),
          ),
          db
            .insert(schema.member)
            .select(
              db
                .select({
                  id: sql<string>`${memberId}`.as("id"),
                  organizationId: sql<string>`${invitation.organizationId}`.as("organization_id"),
                  userId: sql<string>`${user.id}`.as("user_id"),
                  role: sql<string>`${invitation.role ?? "member"}`.as("role"),
                  createdAt: sql<Date>`${Date.now()}`.as("created_at"),
                })
                .from(schema.invitationClaim)
                .where(
                  and(
                    eq(schema.invitationClaim.invitationId, invitation.id),
                    eq(schema.invitationClaim.nonce, nonce),
                  ),
                ),
            )
            .onConflictDoNothing(),
          db
            .update(schema.invitation)
            .set({ status: "accepted" })
            .where(
              and(
                eq(schema.invitation.id, invitation.id),
                sql`exists (select 1 from invitation_claim where invitation_id = ${invitation.id} and nonce = ${nonce})`,
              ),
            ),
        ],
      );

      const [claim] = await db
        .select()
        .from(schema.invitationClaim)
        .where(eq(schema.invitationClaim.invitationId, invitation.id));

      if (claim?.nonce !== nonce) throw new APIError("CONFLICT");

      return ctx.json({ organizationId: invitation.organizationId });
    },
  ),
});
