import { schema } from "@repo/db";
import { APIError } from "better-auth/api";
import { and, eq, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";

import { API_KEY_WARNING } from "../api-key-warning.ts";
import { forbidden, type ApiKeyContext } from "./context.ts";
import { createInput, revokeInput } from "./inputs.ts";

/** Serves the constrained `/api/auth/cache-keys/*` create, revoke and list routes. */
export const cacheKeyRoutes =
  ({ db, auth, storage, epochs, audit, auditInput, policy, epoch, permitted }: ApiKeyContext) =>
  async (request: Request, userId: string) => {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST") throw new APIError("METHOD_NOT_ALLOWED");
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new APIError("BAD_REQUEST");
    }
    if (path === "/api/auth/cache-keys/create") {
      const parsed = createInput.safeParse(raw);
      if (!parsed.success)
        throw new APIError("BAD_REQUEST", { message: "Invalid project, scope, name or expiry" });
      const body = parsed.data;
      await permitted(userId, body.organizationId, "create");
      const limits = await policy(body.organizationId);
      if (limits.apiKeys === "disallowed") throw forbidden();
      const expiresIn = body.expiresIn ?? Math.min(30, limits.maxApiKeyLifetimeDays) * 86400;
      const maxDays = Math.min(90, limits.maxApiKeyLifetimeDays);
      if (expiresIn > maxDays * 86400)
        throw new APIError("BAD_REQUEST", {
          message: `API-key expiry cannot exceed ${maxDays} days under the current policy.`,
        });
      const projectId = body.permissions.project[0]!;
      const [project] = await db
        .select()
        .from(schema.project)
        .where(
          and(
            eq(schema.project.id, projectId),
            eq(schema.project.orgId, body.organizationId),
            isNull(schema.project.archivedAt),
          ),
        );
      if (!project) throw forbidden();
      const orgEpoch = await epoch(`org:${body.organizationId}`);
      const projectEpoch = await epoch(`project:${projectId}`);
      // Server-only invocation: caller-supplied plugin controls are never forwarded.
      const created = await auth.api.createApiKey({
        body: {
          userId,
          organizationId: body.organizationId,
          name: body.name,
          permissions: body.permissions,
          expiresIn,
          remaining: null,
        },
      });
      try {
        await Effect.runPromise(
          audit.commit(
            auditInput(userId, body.organizationId, projectId, created.id, "apiKey.create"),
            (db) => [
              db.insert(schema.cacheApiKey).values({
                id: created.id,
                orgId: body.organizationId,
                projectId,
                orgEpoch,
                projectEpoch,
              }),
            ],
          ),
        );
      } catch (cause) {
        await db.delete(schema.apikey).where(eq(schema.apikey.id, created.id));
        throw cause;
      }
      return Response.json(created, {
        headers: { Warning: API_KEY_WARNING, "Cache-Control": "no-store" },
      });
    }
    if (path === "/api/auth/cache-keys/revoke") {
      const parsed = revokeInput.safeParse(raw);
      if (!parsed.success) throw new APIError("BAD_REQUEST");
      const { keyId, emergency } = parsed.data;
      const [row] = await db
        .select({ key: schema.apikey, stamp: schema.cacheApiKey })
        .from(schema.apikey)
        .innerJoin(schema.cacheApiKey, eq(schema.cacheApiKey.id, schema.apikey.id))
        .where(eq(schema.apikey.id, keyId));
      if (!row) throw new APIError("NOT_FOUND");
      await permitted(userId, row.stamp.orgId, "revoke");
      // Bump first: even a subsequent D1/KV failure cannot preserve emergency access.
      if (emergency) {
        if (!epochs) throw new APIError("SERVICE_UNAVAILABLE");
        await Effect.runPromise(epochs.bump(`project:${row.stamp.projectId}`));
      }
      await Effect.runPromise(
        audit.commit(
          auditInput(
            userId,
            row.stamp.orgId,
            row.stamp.projectId,
            keyId,
            "apiKey.revoke",
            emergency,
          ),
          (db) => [
            db.update(schema.apikey).set({ enabled: false }).where(eq(schema.apikey.id, keyId)),
          ],
        ),
      );
      if (storage) await Effect.runPromise(storage.delete(`cache-key:${row.key.key}`));
      return Response.json({ revoked: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "/api/auth/cache-keys/list") {
      const parsed = z.object({ organizationId: z.string() }).strict().safeParse(raw);
      if (!parsed.success) throw new APIError("BAD_REQUEST");
      const body = parsed.data;
      await permitted(userId, body.organizationId, "revoke");
      const rows = await db
        .select({
          id: schema.apikey.id,
          name: schema.apikey.name,
          createdAt: schema.apikey.createdAt,
          projectId: schema.cacheApiKey.projectId,
          expiresAt: schema.apikey.expiresAt,
          enabled: schema.apikey.enabled,
          permissions: schema.apikey.permissions,
          lastUsedAt: schema.cacheApiKey.lastUsedAt,
        })
        .from(schema.apikey)
        .innerJoin(schema.cacheApiKey, eq(schema.cacheApiKey.id, schema.apikey.id))
        .where(eq(schema.cacheApiKey.orgId, body.organizationId));
      return Response.json(rows, {
        headers: { Warning: API_KEY_WARNING, "Cache-Control": "no-store" },
      });
    }
    throw new APIError("NOT_FOUND");
  };
