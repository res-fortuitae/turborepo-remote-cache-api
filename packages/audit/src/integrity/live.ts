import { Database, schema } from "@repo/db";
import { and, asc, eq, gt, isNotNull, sql } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { decodeEvent, hashEvent } from "../audit-log/hash.ts";
import { AuditLog, AuditLogError, AuditRetention } from "../audit-log/service.ts";
import { type Checkpoint, CheckpointStore, CheckpointStoreError } from "./checkpoint-store.ts";
import { AuditIntegrity, type IntegrityMismatch, type IntegrityReport } from "./service.ts";

const VERIFY_PAGE_SIZE = 1000;

export const AuditIntegrityLive: Layer.Layer<
  AuditIntegrity,
  never,
  Database | CheckpointStore | AuditLog
> = Layer.effect(
  AuditIntegrity,
  Effect.gen(function* () {
    const database = yield* Database;
    const store = yield* CheckpointStore;
    const audit = yield* AuditLog;
    const retention = yield* AuditRetention;

    const query = <A>(operation: string, run: Parameters<typeof database.query<A>>[1]) =>
      database
        .query(operation, run)
        .pipe(
          Effect.mapError(
            (error) => new AuditLogError({ operation: error.operation, cause: error.cause }),
          ),
        );

    const heads = query("AuditIntegrity.heads", (db) =>
      db
        .select({
          chain: schema.auditEvent.chain,
          sequence: schema.auditEvent.sequence,
          id: schema.auditEvent.id,
          hash: schema.auditEvent.hash,
        })
        .from(schema.auditEvent)
        .where(
          and(
            isNotNull(schema.auditEvent.chain),
            sql`not exists (select 1 from audit_event later where later.chain = audit_event.chain and later.sequence > audit_event.sequence)`,
          ),
        )
        .orderBy(asc(schema.auditEvent.chain)),
    );

    const walk = Effect.fn("AuditIntegrity.walk")(function* (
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

    const verify = Effect.gen(function* () {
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

    return {
      writeCheckpoints: Effect.gen(function* () {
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
      }),
      verify,
      verifyAndRecord: Effect.gen(function* () {
        const report = yield* verify;

        if (report.mismatches.length > 0)
          yield* audit.commit(
            {
              scope: "instance",
              actor: { type: "system", id: "audit-verifier", display: "Audit verifier" },
              action: "audit.integrity.failed",
              target: { type: "audit_log", id: "instance" },
              outcome: "error",
              reason: `${report.mismatches.length} mismatch(es)`,
              ip: "",
              userAgent: "",
              requestId: report.verifiedAt,
              metadata: {
                mismatches: report.mismatches.map((mismatch) => ({ ...mismatch })),
              },
            },
            () => [],
          );

        return report;
      }),
    };
  }),
);
