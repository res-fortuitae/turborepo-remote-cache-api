import { schema } from "@repo/db";
import { deleteOrganizationProjects } from "@repo/db";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { and, asc, count, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { InstanceContext } from "./context.ts";

/** Instance-wide organization listing, creation and elevated management. */
export const organizationEndpoints = ({ db, commit, guard, event }: InstanceContext) => ({
  listInstanceOrganizations: createAuthEndpoint(
    "/instance/orgs",
    { method: "GET", use: [guard], query: z.object({ cursor: z.string().optional() }) },
    async (ctx) => {
      const page = await db
        .select()
        .from(schema.organization)
        .where(ctx.query.cursor ? gt(schema.organization.id, ctx.query.cursor) : undefined)
        .orderBy(asc(schema.organization.id))
        .limit(101);
      const organizations = page.slice(0, 100);
      const ids = organizations.map((org) => org.id);
      const [lifecycle, projects, usage] = ids.length
        ? await Promise.all([
            db.select().from(schema.orgLifecycle).where(inArray(schema.orgLifecycle.orgId, ids)),
            db
              .select({
                orgId: schema.project.orgId,
                projects: count(),
                lastSeenAt: sql<number | null>`max(${schema.project.lastSeenAt})`,
              })
              .from(schema.project)
              .where(inArray(schema.project.orgId, ids))
              .groupBy(schema.project.orgId),
            db
              .select({
                orgId: schema.projectUsage.orgId,
                bytes: sql<number>`sum(${schema.projectUsage.bytes})`,
              })
              .from(schema.projectUsage)
              .where(inArray(schema.projectUsage.orgId, ids))
              .groupBy(schema.projectUsage.orgId),
          ])
        : [[], [], []];
      return ctx.json({
        organizations: organizations.map((org) => ({
          ...org,
          archivedAt: lifecycle.find((row) => row.orgId === org.id)?.archivedAt ?? null,
          projects: projects.find((row) => row.orgId === org.id)?.projects ?? 0,
          lastSeenAt: projects.find((row) => row.orgId === org.id)?.lastSeenAt ?? null,
          storageBytes: usage.find((row) => row.orgId === org.id)?.bytes ?? 0,
        })),
        nextCursor: page.length > 100 ? (organizations.at(-1)?.id ?? null) : null,
      });
    },
  ),
  createInstanceOrganization: createAuthEndpoint(
    "/instance/orgs/create",
    {
      method: "POST",
      use: [guard],
      body: z.object({
        name: z.string().min(1).max(100),
        slug: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(64),
        ownerId: z.string().min(1),
      }),
    },
    async (ctx) => {
      const [lead] = await db
        .select()
        .from(schema.user)
        .where(eq(schema.user.id, ctx.body.ownerId));

      if (!lead || lead.banned)
        throw new APIError("BAD_REQUEST", { message: "Active owner required" });

      const org = {
        id: crypto.randomUUID(),
        name: ctx.body.name,
        slug: ctx.body.slug,
        createdAt: new Date(),
      };

      await commit(event(ctx.context.session.user, "instance.org.create", org.id), (db) => [
        db.insert(schema.organization).values(org),
        db.insert(schema.member).values({
          id: crypto.randomUUID(),
          organizationId: org.id,
          userId: lead.id,
          role: "owner",
          createdAt: new Date(),
        }),
      ]);

      return ctx.json({ organization: org });
    },
  ),
  manageInstanceOrganization: createAuthEndpoint(
    "/instance/orgs/manage",
    {
      method: "POST",
      use: [guard],
      body: z.object({
        orgId: z.string().min(1),
        action: z.enum(["archive", "restore", "delete", "transfer"]),
        ownerId: z.string().optional(),
        reason: z.string().trim().min(1).max(1000),
      }),
    },
    async (ctx) => {
      const { orgId, action, ownerId } = ctx.body;
      const actor = ctx.context.session.user;

      const [elevation] = await db
        .select()
        .from(schema.orgElevation)
        .where(
          and(
            eq(schema.orgElevation.userId, actor.id),
            eq(schema.orgElevation.sessionId, ctx.context.session.session.id),
            eq(schema.orgElevation.orgId, orgId),
            gt(schema.orgElevation.expiresAt, Date.now()),
          ),
        );

      if (!elevation)
        throw new APIError("FORBIDDEN", { message: "Explicit org elevation is required" });

      const [org] = await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.id, orgId));

      if (!org) throw new APIError("NOT_FOUND");

      if (action === "transfer") {
        const [lead] = ownerId
          ? await db.select().from(schema.user).where(eq(schema.user.id, ownerId))
          : [];

        if (!lead || lead.banned)
          throw new APIError("BAD_REQUEST", { message: "Active owner required" });
        await commit(
          {
            ...event(actor, "instance.org.transfer", orgId, ctx.body.reason),
            scope: "org",
            orgId,
          },
          (db) => [
            db
              .update(schema.member)
              .set({ role: "admin" })
              .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.role, "owner"))),
            db
              .insert(schema.member)
              .values({
                id: crypto.randomUUID(),
                organizationId: orgId,
                userId: lead.id,
                role: "owner",
                createdAt: new Date(),
              })
              .onConflictDoNothing(),
            db
              .update(schema.member)
              .set({ role: "owner" })
              .where(
                and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, lead.id)),
              ),
          ],
        );
      } else if (action === "delete") {
        await commit(
          {
            ...event(actor, "instance.org.delete", orgId, ctx.body.reason),
            scope: "org",
            orgId,
          },
          (db) => [
            ...deleteOrganizationProjects(db, orgId, Date.now()),
            db.delete(schema.organization).where(eq(schema.organization.id, orgId)),
            db.delete(schema.orgElevation).where(eq(schema.orgElevation.orgId, orgId)),
            db.delete(schema.orgLifecycle).where(eq(schema.orgLifecycle.orgId, orgId)),
          ],
        );
      } else {
        await commit(
          {
            ...event(actor, `instance.org.${action}`, orgId, ctx.body.reason),
            scope: "org",
            orgId,
          },
          (db) => [
            db
              .insert(schema.orgLifecycle)
              .values({ orgId, archivedAt: action === "archive" ? Date.now() : null })
              .onConflictDoUpdate({
                target: schema.orgLifecycle.orgId,
                set: { archivedAt: action === "archive" ? Date.now() : null },
              }),
          ],
        );
      }

      return ctx.json({ success: true });
    },
  ),
});
