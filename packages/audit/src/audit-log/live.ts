import type { AuditEvent } from "@repo/api-spec";
import {
  Database,
  type DatabaseBatch,
  type DatabaseQueries,
  type DatabaseStatement,
  schema,
} from "@repo/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { ulid } from "../ulid.ts";
import { canonicalJson, decodeEvent, hashEvent } from "./hash.ts";
import {
  AUDIT_SCHEMA_VERSION,
  AuditLog,
  AuditLogError,
  type AuditInput,
  type AuditLogService,
  AuditRetention,
  CHAIN_RETRIES,
  OUTBOX_BATCH_SIZE,
  chainOf,
} from "./service.ts";
import { AuditSink, AuditSinkError, AuditSinkUnconfigured } from "./sink.ts";

const build = Effect.fn("AuditLog.build")(function* (input: AuditInput, prevHash: string | null) {
  const now = yield* Clock.currentTimeMillis;

  const unhashed = {
    ...input,
    id: ulid(now),
    ts: new Date(now).toISOString(),
    schemaVersion: AUDIT_SCHEMA_VERSION,
    prevHash,
  } satisfies Omit<AuditEvent, "hash">;

  return yield* decodeEvent({ ...unhashed, hash: yield* hashEvent(unhashed) }).pipe(
    Effect.mapError((cause) => new AuditLogError({ operation: "AuditLog.build", cause })),
  );
});

const insert =
  (event: AuditEvent, chain: string, sequence: number) =>
  (db: DatabaseQueries): DatabaseStatement =>
    db.insert(schema.auditEvent).values({
      id: event.id,
      ts: Date.parse(event.ts),
      schemaVersion: event.schemaVersion,
      orgId: event.orgId ?? null,
      projectId: event.projectId ?? null,
      // Stored canonically: the row is the payload the hash was computed over.
      payload: JSON.parse(canonicalJson(event)),
      prevHash: event.prevHash,
      hash: event.hash,
      chain,
      sequence,
    });

export const AuditLogLive: Layer.Layer<AuditLog, never, Database | AuditSink> = Layer.effect(
  AuditLog,
  Effect.gen(function* () {
    const database = yield* Database;
    const sink = yield* AuditSink;
    const retention = yield* AuditRetention;

    const fromDatabase = Effect.mapError(
      (error: { readonly operation: string; readonly cause: unknown }) =>
        new AuditLogError({ operation: error.operation, cause: error.cause }),
    );

    const head = (chain: string) =>
      database
        .query("AuditLog.head", (db) =>
          db
            .select({ sequence: schema.auditEvent.sequence, hash: schema.auditEvent.hash })
            .from(schema.auditEvent)
            .where(eq(schema.auditEvent.chain, chain))
            .orderBy(desc(schema.auditEvent.sequence))
            .limit(1),
        )
        .pipe(
          fromDatabase,
          Effect.map(([row]) => ({ sequence: row?.sequence ?? 0, hash: row?.hash ?? null })),
        );

    const record = Effect.fn("AuditLog.record")(function* (input: AuditInput) {
      const chain = chainOf(input);
      const previous = yield* head(chain);
      const event = yield* build(input, previous.hash);
      const sequence = previous.sequence + 1;

      return { event, chain, sequence, statement: insert(event, chain, sequence) };
    });

    return {
      record,
      commit: Effect.fn("AuditLog.commit")(function* (input, change) {
        for (let attempt = 0; ; attempt++) {
          const recorded = yield* record(input);

          const result = yield* Effect.result(
            database.batch((db): DatabaseBatch => [recorded.statement(db), ...change(db)]),
          );

          if (Result.isSuccess(result)) return recorded.event;

          // Retry only if another writer took this sequence; otherwise the change failed.
          const lost = (yield* head(recorded.chain)).sequence >= recorded.sequence;

          if (!lost || attempt >= CHAIN_RETRIES)
            return yield* new AuditLogError({
              operation: result.failure.operation,
              cause: result.failure.cause,
            });
        }
      }),
      recordStandalone: Effect.fn("AuditLog.recordStandalone")(function* (input) {
        // No row and no chain position: standalone events are not chained.
        const event = yield* build(input, null).pipe(
          Effect.mapError((cause) => new AuditSinkError({ cause })),
        );
        yield* sink.send([event]);

        return event;
      }),
      drainOutbox: Effect.fn("AuditLog.drainOutbox")(function* (limit = OUTBOX_BATCH_SIZE) {
        const rows = yield* database
          .query("AuditLog.drainOutbox", (db) =>
            db
              .select({ id: schema.auditEvent.id, payload: schema.auditEvent.payload })
              .from(schema.auditEvent)
              .where(
                and(isNull(schema.auditEvent.exportedAt), isNull(schema.auditEvent.exportError)),
              )
              .orderBy(asc(schema.auditEvent.ts), asc(schema.auditEvent.id))
              .limit(limit),
          )
          .pipe(fromDatabase);

        if (rows.length === 0) return 0;

        const events: AuditEvent[] = [];
        const ids: string[] = [];
        let quarantined = 0;
        for (const row of rows) {
          const decoded = yield* Effect.result(decodeEvent(row.payload));
          if (Result.isFailure(decoded)) {
            yield* database
              .query("AuditLog.quarantine", (db) =>
                db
                  .update(schema.auditEvent)
                  .set({ exportError: "AuditEvent schema validation failed" })
                  .where(eq(schema.auditEvent.id, row.id)),
              )
              .pipe(fromDatabase);
            quarantined++;
            yield* Effect.logError("Audit outbox row quarantined", { id: row.id });
          } else {
            events.push(decoded.success);
            ids.push(row.id);
          }
        }
        if (quarantined > 0)
          yield* Effect.logWarning("Audit outbox quarantine count", { quarantined });

        // Mark only rows accepted by the sink. Delivery remains at least once.
        if (events.length > 0) {
          yield* sink.send(events);
          const exportedAt = yield* Clock.currentTimeMillis;
          // D1 allows 100 bindings; reserve one for exportedAt.
          for (let offset = 0; offset < ids.length; offset += 99) {
            yield* database
              .query("AuditLog.markExported", (db) =>
                db
                  .update(schema.auditEvent)
                  .set({ exportedAt })
                  .where(inArray(schema.auditEvent.id, ids.slice(offset, offset + 99))),
              )
              .pipe(fromDatabase);
          }
        }

        return rows.length;
      }),
      prune: Effect.fn("AuditLog.prune")(function* (retentionMillis = retention) {
        const cutoff = (yield* Clock.currentTimeMillis) - retentionMillis;

        const deleted = yield* database
          .query("AuditLog.prune", (db) =>
            db
              .delete(schema.auditEvent)
              .where(
                and(
                  isNotNull(schema.auditEvent.exportedAt),
                  lt(schema.auditEvent.ts, cutoff),
                  // A chain's head is kept, so the next event still links to it.
                  sql`exists (select 1 from audit_event later where later.chain = audit_event.chain and later.sequence > audit_event.sequence)`,
                ),
              )
              .returning({ id: schema.auditEvent.id }),
          )
          .pipe(fromDatabase);

        return deleted.length;
      }),
    } satisfies AuditLogService;
  }),
);

/**
 * Without an export sink, standalone denials need the same durable D1 history
 * as transactional events. They extend the fixed denial chain and remain unexported.
 */
export const AuditLogD1Only: Layer.Layer<AuditLog, never, Database> = Layer.effect(
  AuditLog,
  Effect.gen(function* () {
    const audit = yield* AuditLog;

    return {
      ...audit,
      recordStandalone: (input: AuditInput) =>
        audit
          .commit(input, () => [])
          .pipe(Effect.mapError((cause) => new AuditSinkError({ cause }))),
    } satisfies AuditLogService;
  }),
).pipe(Layer.provide(AuditLogLive), Layer.provide(AuditSinkUnconfigured));
