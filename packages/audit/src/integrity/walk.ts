import { schema } from "@repo/db";
import { and, asc, eq, gt } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { decodeEvent, hashEvent } from "../audit-log/hash.ts";
import type { Checkpoint } from "./checkpoint-store.ts";
import { type createIntegrityQueries, VERIFY_PAGE_SIZE } from "./queries.ts";
import type { IntegrityMismatch } from "./service.ts";

export const createChainWalk = (
  query: ReturnType<typeof createIntegrityQueries>["query"],
  retention: number,
) =>
  Effect.fn("AuditIntegrity.walk")(function* (
    chain: string,
    checkpoints: readonly Checkpoint[],
    now: number,
  ) {
    const mismatches: IntegrityMismatch[] = [];
    const hashes = new Map<number, { id: string; hash: string | null }>();

    const proven = checkpoints
      .filter(
        (c) =>
          c.scope === chain &&
          c.exportedPrefix !== undefined &&
          c.exportedPrefix.latestTs < now - retention,
      )
      .reduce((count, c) => Math.max(count, c.exportedPrefix?.count ?? 0), 0);

    let previous: { sequence: number; hash: string | null } | undefined;

    for (;;) {
      const after = previous?.sequence ?? 0;

      const rows = yield* query("AuditIntegrity.walk", (db) =>
        db
          .select()
          .from(schema.auditEvent)
          .where(and(eq(schema.auditEvent.chain, chain), gt(schema.auditEvent.sequence, after)))
          .orderBy(asc(schema.auditEvent.sequence))
          .limit(VERIFY_PAGE_SIZE),
      );

      for (const row of rows) {
        const sequence = row.sequence ?? 0;
        const mismatch = (reason: string) => mismatches.push({ chain, sequence, reason });

        hashes.set(sequence, { id: row.id, hash: row.hash });

        if (previous === undefined && sequence > 1) {
          if (sequence - 1 > proven) mismatch("missing prefix lacks expired export evidence");

          for (const checkpoint of checkpoints.filter(
            (c) => c.scope === chain && c.count === sequence - 1,
          )) {
            if (row.prevHash !== checkpoint.lastHash)
              mismatch("previous hash does not match checkpoint");
          }
        }

        if (previous === undefined && sequence === 1 && row.prevHash !== null)
          mismatch("first event has a previous hash");

        if (previous !== undefined && sequence !== previous.sequence + 1)
          mismatch(`sequence gap after ${previous.sequence}`);

        if (previous !== undefined && row.prevHash !== previous.hash)
          mismatch("previous hash does not match the preceding event");

        const decoded = yield* Effect.result(decodeEvent(row.payload));

        if (Result.isFailure(decoded)) mismatch("payload is not a valid event");
        else {
          const { hash, ...unhashed } = decoded.success;

          if (
            hash !== row.hash ||
            unhashed.prevHash !== row.prevHash ||
            unhashed.id !== row.id ||
            (unhashed.orgId ?? null) !== row.orgId ||
            Date.parse(unhashed.ts) !== row.ts
          )
            mismatch("payload does not match its row");

          if ((yield* hashEvent(unhashed)) !== row.hash) mismatch("hash does not match payload");
        }

        previous = { sequence, hash: row.hash };
      }

      if (rows.length < VERIFY_PAGE_SIZE) break;
    }

    return { mismatches, hashes, head: previous?.sequence ?? 0 };
  });
