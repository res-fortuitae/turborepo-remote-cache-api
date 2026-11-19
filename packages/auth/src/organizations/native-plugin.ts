import { schema } from "@repo/db";
import { deleteOrganizationProjects } from "@repo/db";
import { organizationAccess, organizationRoles } from "../organization-access.ts";
import { APIError } from "better-auth/api";
import { organization } from "better-auth/plugins/organization";
import { and, eq } from "drizzle-orm";
import { readInstancePolicy } from "../instance/policy.ts";
import type { OrganizationContext } from "./context.ts";

/** Better Auth's organization plugin with lifecycle, slug and ownership guards. */
export const nativeOrganizationPlugin = ({
  db,
  config,
  record,
  event,
  activeOrg,
}: OrganizationContext) =>
  organization({
    allowUserToCreateOrganization: async (user) => {
      const [live] = await db.select().from(schema.user).where(eq(schema.user.id, user.id));
      const policy = await readInstancePolicy(db, config);

      return (
        !!live &&
        !live.banned &&
        (policy.orgCreation === "anyone" || live.role === "owner" || live.role === "admin")
      );
    },
    ac: organizationAccess,
    roles: organizationRoles,
    dynamicAccessControl: { enabled: true, maximumRolesPerOrganization: 50 },
    teams: {
      enabled: true,
      defaultTeam: { enabled: false },
      allowRemovingAllTeams: true,
      maximumTeams: config.groups?.maxGroups ?? 50,
      maximumMembersPerTeam: config.groups?.maxMembersPerGroup ?? 1000,
    },
    creatorRole: "owner",
    requireEmailVerificationOnInvitation: true,
    organizationHooks: {
      beforeCreateTeam: async ({ organization: org }) => {
        await activeOrg(org.id);
      },
      beforeUpdateTeam: async ({ organization: org }) => {
        await activeOrg(org.id);
      },
      beforeDeleteTeam: async ({ organization: org }) => {
        await activeOrg(org.id);
      },
      beforeAddTeamMember: async ({ teamMember, organization: org }) => {
        await activeOrg(org.id);

        const [member] = await db
          .select()
          .from(schema.member)
          .where(
            and(
              eq(schema.member.organizationId, org.id),
              eq(schema.member.userId, teamMember.userId),
            ),
          );

        if (!member)
          throw new APIError("FORBIDDEN", {
            message: "Groups contain organization members only",
          });
      },

      beforeCreateOrganization: async ({ organization: org }) => {
        if (!org.slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(org.slug) || org.slug.length > 64)
          throw new APIError("BAD_REQUEST", { message: "Invalid TURBO_TEAM slug" });
      },

      beforeUpdateOrganization: async ({ organization: org, member }) => {
        if (org.slug !== undefined)
          throw new APIError("BAD_REQUEST", { message: "TURBO_TEAM slug is immutable" });
        await activeOrg(member.organizationId);
      },

      beforeDeleteOrganization: async ({ organization: org, user }) => {
        await record(event(user, org.id, "org.delete.requested", org.id), (db) =>
          deleteOrganizationProjects(db, org.id, Date.now()),
        );
      },
      afterDeleteOrganization: async ({ organization: org, user }) => {
        await record(event(user, org.id, "org.deleted", org.id), (db) => [
          db.delete(schema.orgLifecycle).where(eq(schema.orgLifecycle.orgId, org.id)),
          db.delete(schema.orgElevation).where(eq(schema.orgElevation.orgId, org.id)),
          db.delete(schema.organizationPolicy).where(eq(schema.organizationPolicy.orgId, org.id)),
        ]);
      },
      beforeRemoveMember: async ({ member, organization: org }) => {
        if (member.role.split(",").includes("owner"))
          throw new APIError("FORBIDDEN", {
            message: "Transfer ownership before removing an owner",
          });
        await activeOrg(org.id);
      },
      beforeUpdateMemberRole: async ({ member, organization: org, newRole }) => {
        if (member.role.split(",").includes("owner"))
          throw new APIError("FORBIDDEN", { message: "Use elevated ownership transfer" });
        await activeOrg(org.id);

        if (newRole.split(",").includes("owner"))
          throw new APIError("FORBIDDEN", { message: "Use organization ownership transfer" });
      },
    },
  });
