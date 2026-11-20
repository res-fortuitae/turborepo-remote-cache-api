import { schema } from "@repo/db";
import { and, asc, eq, gt } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { decodeEvent } from "../audit-log/hash.ts";
import {
  type Checkpoint,
  CheckpointStoreError,
  type CheckpointStoreService,
} from "./checkpoint-store.ts";
import { type createIntegrityQueries, VERIFY_PAGE_SIZE } from "./queries.ts";

export const createCheckpointWriter = (
  store: CheckpointStoreService,
  { query, heads }: ReturnType<typeof createIntegrityQueries>,
) =>
  Effect.gen(function* () {
    const date = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10);

    const checkpoints = (yield* heads).flatMap((head) =>
      head.chain === null || head.sequence === null || head.hash === null
        ? []
        : [
            {
              scope: head.chain,
              lastId: head.id,
              lastHash: head.hash,
              count: head.sequence,
              date,
            },
          ],
    );

    const existing = yield* store.list;
    const written: Checkpoint[] = [];
    const failures: CheckpointStoreError[] = [];

    for (const checkpoint of checkpoints) {
      const sameDay = existing.find((c) => c.scope === checkpoint.scope && c.date === date);

      if (sameDay !== undefined) {
        written.push(sameDay);
        continue;
      }

      // Persist export evidence outside D1 before retention can remove the prefix.
      let prefix = existing
        .filter((c) => c.scope === checkpoint.scope && c.exportedPrefix !== undefined)
        .flatMap((c) => (c.exportedPrefix === undefined ? [] : [c.exportedPrefix]))
        .sort((a, b) => b.count - a.count)[0] ?? { count: 0, latestTs: 0 };

      let after = prefix.count;
      let done = false;

      while (!done) {
        const rows = yield* query("AuditIntegrity.exports", (db) =>
          db
            .select()
            .from(schema.auditEvent)
            .where(
              and(
                eq(schema.auditEvent.chain, checkpoint.scope),
                gt(schema.auditEvent.sequence, after),
              ),
            )
            .orderBy(asc(schema.auditEvent.sequence))
            .limit(VERIFY_PAGE_SIZE),
        );

        for (const row of rows) {
          if (row.sequence !== prefix.count + 1 || row.exportedAt === null) {
            done = true;
            break;
          }

          const decoded = yield* Effect.result(decodeEvent(row.payload));

          if (Result.isFailure(decoded) || Date.parse(decoded.success.ts) !== row.ts) {
            done = true;
            break;
          }

          prefix = {
            count: row.sequence,
            latestTs: Math.max(prefix.latestTs, Date.parse(decoded.success.ts)),
          };
        }

        after = prefix.count;

        if (rows.length < VERIFY_PAGE_SIZE) done = true;
      }

      const candidate = { ...checkpoint, exportedPrefix: prefix };
      const result = yield* Effect.result(store.put(candidate));

      if (Result.isFailure(result)) failures.push(result.failure);
      else written.push(candidate);
    }

    if (failures.length > 0) return yield* new CheckpointStoreError({ cause: failures });

    return written;
  });
