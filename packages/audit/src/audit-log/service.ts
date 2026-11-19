import type { AuditEvent } from "@repo/api-spec";
import type { DatabaseQueries, DatabaseStatement } from "@repo/db";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { AuditSinkError } from "./sink.ts";

export const AUDIT_SCHEMA_VERSION = 1;

/** D1 keeps exported events this long; older history lives in the sink. */
export const AUDIT_RETENTION_MILLIS = 90 * 24 * 60 * 60 * 1000;

export const AuditRetention = Context.Reference<number>("@repo/audit/AuditRetention", {
  defaultValue: () => AUDIT_RETENTION_MILLIS,
});

export const OUTBOX_BATCH_SIZE = 100;

/** What a caller describes; the log assigns `id`, `ts`, the version and the hashes. */
export type AuditInput = Omit<AuditEvent, "id" | "ts" | "schemaVersion" | "prevHash" | "hash">;

export class AuditLogError extends Schema.TaggedError<AuditLogError>()("AuditLogError", {
  operation: Schema.String,
  cause: Schema.Unknown,
}) {}

/** Retries when a concurrent writer extends the same chain first. */
export const CHAIN_RETRIES = 5;

/**
 * A recorded event and the insert that persists it inside the caller's batch.
 * The insert takes the next `sequence` on `chain`; if another writer took it
 * first, the batch fails and the caller records again (or uses `commit`).
 */
export interface AuditRecord {
  readonly event: AuditEvent;
  readonly chain: string;
  readonly sequence: number;
  readonly statement: (db: DatabaseQueries) => DatabaseStatement;
}

/** Denials never consume an admin chain position, even for an attacker-chosen org. */
export const chainOf = (input: Pick<AuditInput, "scope" | "orgId" | "outcome">) =>
  input.outcome === "deny"
    ? "instance:denials"
    : input.scope === "org" && input.orgId !== undefined
      ? `org:${input.orgId}`
      : "instance";

export interface AuditLogService {
  /**
   * Builds the event and its outbox insert. Callers put `statement` in the same
   * `Database.batch` as the change it describes, so both commit or neither does.
   */
  readonly record: (input: AuditInput) => Effect.Effect<AuditRecord, AuditLogError>;
  /**
   * Commits `change` and the event in one batch, re-recording on a lost chain
   * race. Failures of the change itself are returned, not retried.
   */
  readonly commit: (
    input: AuditInput,
    change: (db: DatabaseQueries) => readonly DatabaseStatement[],
  ) => Effect.Effect<AuditEvent, AuditLogError>;
  /**
   * Sends an event straight to the sink, without a D1 row. For high-volume
   * denials that change nothing; run it under `waitUntil`.
   */
  readonly recordStandalone: (input: AuditInput) => Effect.Effect<AuditEvent, AuditSinkError>;
  /** Exports healthy rows and quarantines invalid rows. Returns the total processed count. */
  readonly drainOutbox: (limit?: number) => Effect.Effect<number, AuditLogError | AuditSinkError>;
  /**
   * Deletes exported rows older than the retention window, except each chain's
   * head. Returns the count.
   */
  readonly prune: (retentionMillis?: number) => Effect.Effect<number, AuditLogError>;
}

export class AuditLog extends Context.Service<AuditLog, AuditLogService>()(
  "@repo/audit/AuditLog",
) {}
