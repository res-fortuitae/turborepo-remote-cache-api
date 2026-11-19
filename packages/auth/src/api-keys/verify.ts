import { defaultKeyHasher } from "@better-auth/api-key";
import { schema } from "@repo/db";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { Effect, Option } from "effect";
import { forbidden, type ApiKeyContext } from "./context.ts";
import { permissions } from "./inputs.ts";
import type { VerifiedApiKey } from "./services.ts";

/** Verifies a presented cache API key against its stamp, policy and revocation epochs. */
export const verifyApiKey =
  ({ db, storage, background, policy, epoch }: ApiKeyContext) =>
  async (key: string): Promise<VerifiedApiKey> => {
    if (!/^tcache_[A-Za-z0-9_-]{32,128}$/.test(key)) throw forbidden();
    const hash = await defaultKeyHasher(key);
    const value = await (async () => {
      const [row] = await db
        .select({ key: schema.apikey, stamp: schema.cacheApiKey })
        .from(schema.apikey)
        .innerJoin(schema.cacheApiKey, eq(schema.cacheApiKey.id, schema.apikey.id))
        .where(eq(schema.apikey.key, hash));
      if (!row || !row.key.enabled || !row.key.expiresAt) throw forbidden();
      const p = permissions.parse(JSON.parse(row.key.permissions ?? "null"));
      if (row.key.referenceId !== row.stamp.orgId || p.project[0] !== row.stamp.projectId)
        throw forbidden();
      return {
        id: row.key.id,
        orgId: row.stamp.orgId,
        projectId: row.stamp.projectId,
        scope: p.cache.includes("write") ? ("read write" as const) : ("read" as const),
        issuedAt: row.key.createdAt.getTime(),
        expiresAt: row.key.expiresAt.getTime(),
        orgEpoch: row.stamp.orgEpoch,
        projectEpoch: row.stamp.projectEpoch,
      };
    })();
    const currentPolicy = await policy(value.orgId);
    if (
      value.expiresAt <= Date.now() ||
      currentPolicy.apiKeys === "disallowed" ||
      Math.floor((value.expiresAt - value.issuedAt) / 1000) >
        currentPolicy.maxApiKeyLifetimeDays * 86400 ||
      value.orgEpoch < (await epoch(`org:${value.orgId}`)) ||
      value.projectEpoch < (await epoch(`project:${value.projectId}`))
    )
      throw forbidden();
    // Conditional D1 update runs at most once per minute per key and location,
    // gated by a KV marker. The marker is a throttle, never an authority for
    // verification or revocation, so sampling failures never reject a valid key.
    // Without a background runner the rare update is awaited inline: Better Auth
    // runs verification in plain promises, outside the Worker's request context.
    if (storage) {
      try {
        if (Option.isNone(await Effect.runPromise(storage.get(`cache-key-used:${value.id}`)))) {
          await Effect.runPromise(storage.set(`cache-key-used:${value.id}`, "1", 60));
          const update = db
            .update(schema.cacheApiKey)
            .set({ lastUsedAt: Date.now() })
            .where(
              and(
                eq(schema.cacheApiKey.id, value.id),
                or(
                  isNull(schema.cacheApiKey.lastUsedAt),
                  lt(schema.cacheApiKey.lastUsedAt, Date.now() - 60000),
                ),
              ),
            )
            .then(() => {});

          if (background) background.run(update);
          else await update;
        }
      } catch (cause) {
        console.error("API key usage sampling failed", cause);
      }
    }
    return value;
  };
