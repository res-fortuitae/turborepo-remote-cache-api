import { schema } from "@repo/db";
import { clampPolicy } from "@repo/deploy-config";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { requirePasskeyProof } from "../passkey-proof.ts";
import type { InstanceContext } from "./context.ts";
import { decodePolicy, readInstancePolicy } from "./policy.ts";

/** Admin notifications, instance policy and instance roles. */
export const settingsEndpoints = ({ db, config, commit, guard, event }: InstanceContext) => ({
  instanceNotifications: createAuthEndpoint(
    "/instance/notifications",
    { method: "GET", use: [guard] },
    async (ctx) =>
      ctx.json({
        notifications: await db
          .select()
          .from(schema.notification)
          .where(eq(schema.notification.userId, ctx.context.session.user.id))
          .limit(100),
      }),
  ),
  instanceSettings: createAuthEndpoint(
    "/instance/settings",
    { method: "GET", use: [guard] },
    async (ctx) =>
      ctx.json({
        policy: await readInstancePolicy(db, config),
        ceilings: config.identityCeilings ?? {},
      }),
  ),
  updateInstanceSettings: createAuthEndpoint(
    "/instance/settings",
    { method: "POST", use: [guard], body: z.object({ policy: z.unknown() }) },
    async (ctx) => {
      let policy;

      try {
        policy = clampPolicy(decodePolicy(ctx.body.policy), config.identityCeilings ?? {});
      } catch {
        throw new APIError("BAD_REQUEST", { message: "Invalid instance policy" });
      }

      if (policy.requirePasskeyForAdmins)
        await requirePasskeyProof(db, ctx.context.session.session.id, ctx.context.session.user.id);

      await commit(
        event(ctx.context.session.user, "instance.settings.update", "instance"),
        (db) => [
          db
            .insert(schema.instanceSettings)
            .values({
              id: 1,
              schemaVersion: 1,
              settings: {
                ...policy,
                allowedEmailDomains: [...policy.allowedEmailDomains],
                allowedGithubOrgs: [...policy.allowedGithubOrgs],
                allowedOidcIssuers: [...policy.allowedOidcIssuers],
              },
              updatedAt: Date.now(),
            })
            .onConflictDoUpdate({
              target: schema.instanceSettings.id,
              set: {
                settings: {
                  ...policy,
                  allowedEmailDomains: [...policy.allowedEmailDomains],
                  allowedGithubOrgs: [...policy.allowedGithubOrgs],
                  allowedOidcIssuers: [...policy.allowedOidcIssuers],
                },
                updatedAt: Date.now(),
              },
            }),
        ],
      );

      return ctx.json({ policy });
    },
  ),
  setInstanceRole: createAuthEndpoint(
    "/instance/set-role",
    {
      method: "POST",
      use: [guard],
      body: z.object({
        userId: z.string().min(1),
        role: z.enum(["owner", "admin", "auditor", "member"]),
      }),
    },
    async (ctx) => {
      const actor = ctx.context.session.user;

      const [target] = await db
        .select()
        .from(schema.user)
        .where(eq(schema.user.id, ctx.body.userId));

      if (!target) throw new APIError("NOT_FOUND");

      if (actor.role !== "owner" && (target.role === "owner" || ctx.body.role === "owner"))
        throw new APIError("FORBIDDEN");
      await commit(event(actor, "instance.user.role", target.id), (db) => [
        db
          .update(schema.user)
          .set({ role: ctx.body.role })
          .where(
            and(
              eq(schema.user.id, target.id),
              // SQL runs atomically: concurrent demotions cannot remove the last owner.
              sql`(${schema.user.role} != 'owner' or ${ctx.body.role} = 'owner' or (select count(*) from user where role = 'owner' and coalesce(banned, 0) = 0) > 1)`,
            ),
          ),
        db.delete(schema.session).where(eq(schema.session.userId, target.id)),
      ]);

      const [updated] = await db.select().from(schema.user).where(eq(schema.user.id, target.id));

      if (updated?.role !== ctx.body.role)
        throw new APIError("CONFLICT", { message: "The instance must retain an active owner" });

      return ctx.json({ user: updated });
    },
  ),
});
