import { schema } from "@repo/db";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import type { InstanceContext } from "./context.ts";

/** Time-boxed, audited admin elevation into an organization. */
export const elevationEndpoints = ({ db, commit, guard, event }: InstanceContext) => ({
  listElevations: createAuthEndpoint(
    "/instance/orgs/elevations",
    { method: "GET", use: [guard] },
    async (ctx) =>
      ctx.json({
        elevations: await db
          .select({
            id: schema.orgElevation.id,
            orgId: schema.orgElevation.orgId,
            reason: schema.orgElevation.reason,
            expiresAt: schema.orgElevation.expiresAt,
            organization: {
              id: schema.organization.id,
              name: schema.organization.name,
              slug: schema.organization.slug,
            },
          })
          .from(schema.orgElevation)
          .innerJoin(schema.organization, eq(schema.organization.id, schema.orgElevation.orgId))
          .where(
            and(
              eq(schema.orgElevation.userId, ctx.context.session.user.id),
              eq(schema.orgElevation.sessionId, ctx.context.session.session.id),
              gt(schema.orgElevation.expiresAt, Date.now()),
            ),
          )
          .limit(100),
      }),
  ),
  leaveElevation: createAuthEndpoint(
    "/instance/orgs/leave",
    { method: "POST", use: [guard], body: z.object({ orgId: z.string().min(1) }) },
    async (ctx) => {
      await commit(
        {
          ...event(ctx.context.session.user, "instance.org.leave", ctx.body.orgId),
          scope: "org",
          orgId: ctx.body.orgId,
        },
        (q) => [
          q
            .delete(schema.orgElevation)
            .where(
              and(
                eq(schema.orgElevation.userId, ctx.context.session.user.id),
                eq(schema.orgElevation.sessionId, ctx.context.session.session.id),
                eq(schema.orgElevation.orgId, ctx.body.orgId),
              ),
            ),
        ],
      );
      return ctx.json({ success: true });
    },
  ),
  elevateOrganization: createAuthEndpoint(
    "/instance/orgs/elevate",
    {
      method: "POST",
      use: [guard],
      body: z.object({
        orgId: z.string().min(1),
        reason: z.string().trim().min(1).max(1000),
        ttlSeconds: z.number().int().min(1).max(900).default(300),
      }),
    },
    async (ctx) => {
      const [org] = await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.id, ctx.body.orgId));

      if (!org) throw new APIError("NOT_FOUND");

      const elevation = {
        id: crypto.randomUUID(),
        userId: ctx.context.session.user.id,
        sessionId: ctx.context.session.session.id,
        orgId: org.id,
        reason: ctx.body.reason,
        expiresAt: Date.now() + ctx.body.ttlSeconds * 1000,
      };

      const input = {
        ...event(ctx.context.session.user, "instance.org.elevate", org.id, ctx.body.reason),
        scope: "org" as const,
        orgId: org.id,
        metadata: { expiresAt: elevation.expiresAt },
      };

      await commit(input, (db) => [
        db
          .delete(schema.orgElevation)
          .where(
            and(
              eq(schema.orgElevation.userId, elevation.userId),
              eq(schema.orgElevation.sessionId, elevation.sessionId),
              eq(schema.orgElevation.orgId, elevation.orgId),
            ),
          ),
        db.insert(schema.orgElevation).values(elevation),
      ]);

      return ctx.json({ elevation });
    },
  ),
});
