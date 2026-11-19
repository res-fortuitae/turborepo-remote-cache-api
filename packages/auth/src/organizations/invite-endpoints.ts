import { schema } from "@repo/db";
import { canDelegateOrganizationRole } from "../organization-access.ts";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { signInviteLink } from "../invite-link.ts";
import type { OrganizationContext } from "./context.ts";

/** Signed invitations by email or GitHub username, rate limited per inviter. */
export const inviteEndpoints = (
  {
    db,
    config,
    record,
    event,
    fresh,
    adminMember,
    eligibleEmail,
    recipientEligible,
  }: OrganizationContext,
  sendInvitation?: (email: string, org: string, url: string) => Promise<boolean>,
) => ({
  inviteOrganizationMember: createAuthEndpoint(
    "/organization/invite",
    {
      method: "POST",
      use: [fresh],
      body: z.object({
        organizationId: z.string(),
        email: z.email().optional(),
        githubUsername: z
          .string()
          .regex(/^[a-zA-Z0-9-]{1,39}$/)
          .optional(),
        role: z
          .string()
          .regex(/^[a-zA-Z0-9_-]+$/)
          .default("member"),
      }),
    },
    async (ctx) => {
      const user = ctx.context.session.user;
      await adminMember(ctx.body.organizationId, user.id);

      if (!(await canDelegateOrganizationRole(db, ctx.body.organizationId, user.id, ctx.body.role)))
        throw new APIError("FORBIDDEN", {
          message: "Cannot delegate this organization role",
        });
      let email = ctx.body.email?.toLowerCase();

      if (ctx.body.githubUsername) {
        const [recipient] = await db
          .select({ email: schema.user.email, id: schema.user.id })
          .from(schema.account)
          .innerJoin(schema.user, eq(schema.account.userId, schema.user.id))
          .where(
            and(
              sql`lower(${schema.account.githubLogin}) = ${ctx.body.githubUsername.toLowerCase()}`,
              eq(schema.account.providerId, "github"),
            ),
          );

        if (!recipient)
          throw new APIError("BAD_REQUEST", {
            message: "GitHub recipient must sign in once before a username invitation",
          });
        email = recipient.email.toLowerCase();
        await recipientEligible(recipient.id, email, ctx.body.organizationId);
      }

      if (!email)
        throw new APIError("BAD_REQUEST", { message: "Email or GitHub username required" });
      await eligibleEmail(email, ctx.body.organizationId);

      const [knownRecipient] = await db
        .select()
        .from(schema.user)
        .where(sql`lower(${schema.user.email}) = ${email}`);

      if (knownRecipient)
        await recipientEligible(knownRecipient.id, email, ctx.body.organizationId);
      const key = `${user.id}:${ctx.body.organizationId}:${Math.floor(Date.now() / 3600000)}`;

      const [window] = await db
        .insert(schema.invitationWindow)
        .values({ key, count: 1 })
        .onConflictDoUpdate({
          target: schema.invitationWindow.key,
          set: { count: sql`${schema.invitationWindow.count} + 1` },
        })
        .returning();

      if (!window || window.count > 10) throw new APIError("TOO_MANY_REQUESTS");

      const [org] = await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.id, ctx.body.organizationId));

      if (!org) throw new APIError("NOT_FOUND");

      const invitation = {
        id: crypto.randomUUID(),
        organizationId: org.id,
        inviterId: user.id,
        email,
        role: ctx.body.role,
        status: "pending",
        expiresAt: new Date(Date.now() + 48 * 3600000),
        createdAt: new Date(),
      };

      await record(event(user, org.id, "org.invitation.created", invitation.id), (db) => [
        db.insert(schema.invitation).values(invitation),
      ]);
      const url = await signInviteLink(config, invitation.id, invitation.expiresAt);
      const delivered = sendInvitation ? await sendInvitation(email, org.name, url) : false;
      await record(
        event(
          user,
          org.id,
          delivered ? "org.invitation.mail.accepted" : "org.invitation.link.created",
          invitation.id,
        ),
      );

      return ctx.json({ invitation, url, delivered });
    },
  ),
});
