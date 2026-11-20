import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { CheckpointStoreService } from "./checkpoint-store.ts";
import type { createIntegrityQueries } from "./queries.ts";
import type { IntegrityMismatch, IntegrityReport } from "./service.ts";
import type { createChainWalk } from "./walk.ts";

export const createIntegrityVerify = (
  store: CheckpointStoreService,
  heads: ReturnType<typeof createIntegrityQueries>["heads"],
  walk: ReturnType<typeof createChainWalk>,
  retention: number,
) =>
  Effect.gen(function* () {
    const verifiedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    const checkpoints = yield* store.list;

    const chains = new Set([
      ...(yield* heads).flatMap((head) => (head.chain === null ? [] : [head.chain])),
      ...checkpoints.map((checkpoint) => checkpoint.scope),
    ]);

    const mismatches: IntegrityMismatch[] = [];
    let events = 0;

    for (const chain of [...chains].sort()) {
      const walked = yield* walk(chain, checkpoints, Date.parse(verifiedAt));
      mismatches.push(...walked.mismatches);
      events += walked.hashes.size;

      for (const checkpoint of checkpoints.filter((each) => each.scope === chain)) {
        const row = walked.hashes.get(checkpoint.count);

        const mismatch = (reason: string) =>
          mismatches.push({ chain, sequence: checkpoint.count, reason });

        if (checkpoint.count > walked.head)
          mismatch(`events after the ${checkpoint.date} checkpoint are missing`);
        else if (
          row !== undefined &&
          (row.id !== checkpoint.lastId || row.hash !== checkpoint.lastHash)
        )
          mismatch(`event differs from the ${checkpoint.date} checkpoint`);
        else if (
          row === undefined &&
          !checkpoints.some(
            (c) =>
              c.scope === chain &&
              c.exportedPrefix !== undefined &&
              c.exportedPrefix.count >= checkpoint.count &&
              c.exportedPrefix.latestTs < Date.parse(verifiedAt) - retention,
          )
        )
          mismatch(`missing event lacks expired export evidence for ${checkpoint.date}`);
      }
    }

    return { verifiedAt, chains: chains.size, events, mismatches } satisfies IntegrityReport;
  });
