import { schema } from "@repo/db";
import { InstancePolicy, tightenPolicy } from "@repo/deploy-config";
import * as Schema from "effect/Schema";
import { hasOrganizationPermission } from "../organization-access.ts";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { readInstancePolicy } from "../instance/policy.ts";
import type { OrganizationContext } from "./context.ts";

/** Reads or tightens the organization's identity policy. */
export const policyEndpoints = ({
  db,
  config,
  record,
  event,
  activeOrg,
  fresh,
}: OrganizationContext) => ({
  organizationPolicy: createAuthEndpoint(
    "/organization/policy",
    {
      method: "POST",
      use: [fresh],
      body: z.object({ organizationId: z.string(), policy: z.unknown().optional() }),
    },
    async (ctx) => {
      const orgId = ctx.body.organizationId;
      await activeOrg(orgId);

      if (
        !(await hasOrganizationPermission(
          db,
          orgId,
          ctx.context.session.user.id,
          "settings",
          "update",
        ))
      )
        throw new APIError("FORBIDDEN");
      const instance = await readInstancePolicy(db, config);

      if (ctx.body.policy === undefined) {
        const [row] = await db
          .select()
          .from(schema.organizationPolicy)
          .where(eq(schema.organizationPolicy.orgId, orgId));

        return ctx.json({
          policy: row
            ? tightenPolicy(instance, Schema.decodeUnknownSync(InstancePolicy)(row.settings))
            : instance,
        });
      }

      let policy;

      try {
        policy = tightenPolicy(instance, Schema.decodeUnknownSync(InstancePolicy)(ctx.body.policy));
      } catch {
        throw new APIError("BAD_REQUEST");
      }

      const settings = {
        ...policy,
        allowedEmailDomains: [...policy.allowedEmailDomains],
        allowedGithubOrgs: [...policy.allowedGithubOrgs],
        allowedOidcIssuers: [...policy.allowedOidcIssuers],
      };

      await record(event(ctx.context.session.user, orgId, "org.policy.update", orgId), (db) => [
        db
          .insert(schema.organizationPolicy)
          .values({ orgId, settings, updatedAt: Date.now() })
          .onConflictDoUpdate({
            target: schema.organizationPolicy.orgId,
            set: { settings, updatedAt: Date.now() },
          }),
      ]);

      return ctx.json({ policy });
    },
  ),
});
