import type { SessionReader } from "../session-reader.ts";
import type { AuditLogService } from "@repo/audit";
import type { DatabaseDrizzle } from "@repo/db";
import type { AuthSettings } from "@repo/deploy-config";
import { organizationContext } from "./context.ts";
import { invitationEndpoints } from "./invitation-endpoints.ts";
import { inviteEndpoints } from "./invite-endpoints.ts";
import { membershipEndpoints } from "./membership-endpoints.ts";
import { nativeOrganizationPlugin } from "./native-plugin.ts";
import { policyEndpoints } from "./policy-endpoints.ts";
import { organizationRequestGuard } from "./request-guard.ts";

export const organizationPlugins = (
  readSession: SessionReader,
  db: DatabaseDrizzle,
  config: AuthSettings,
  audit?: AuditLogService,
  sendInvitation?: (email: string, org: string, url: string) => Promise<boolean>,
) => {
  const context = organizationContext(readSession, db, config, audit);
  const membership = membershipEndpoints(context);
  const policy = policyEndpoints(context);
  const invite = inviteEndpoints(context, sendInvitation);
  const invitation = invitationEndpoints(context);

  return [
    nativeOrganizationPlugin(context),
    {
      id: "organization-policy",
      endpoints: {
        myOrganizationPermissions: membership.myOrganizationPermissions,
        transferOrganizationOwnership: membership.transferOrganizationOwnership,
        organizationPolicy: policy.organizationPolicy,
        inviteOrganizationMember: invite.inviteOrganizationMember,
        listOrganizationGroupMembers: membership.listOrganizationGroupMembers,
        organizationInvitationLink: invitation.organizationInvitationLink,
        acceptSignedOrganizationInvitation: invitation.acceptSignedOrganizationInvitation,
      },
      hooks: {
        before: [organizationRequestGuard(context)],
      },
    },
  ];
};
