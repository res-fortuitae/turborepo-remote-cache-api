import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { AuditLogError } from "../audit-log/service.ts";
import type { Checkpoint, CheckpointStoreError } from "./checkpoint-store.ts";

export interface IntegrityMismatch {
  readonly chain: string;
  readonly sequence: number | null;
  readonly reason: string;
}

export interface IntegrityReport {
  readonly verifiedAt: string;
  readonly chains: number;
  readonly events: number;
  readonly mismatches: readonly IntegrityMismatch[];
}

export interface AuditIntegrityService {
  /** Writes today's head of every chain. Returns the checkpoints written. */
  readonly writeCheckpoints: Effect.Effect<
    readonly Checkpoint[],
    AuditLogError | CheckpointStoreError
  >;
  /** Re-walks every chain in D1 and compares it with the checkpoints. */
  readonly verify: Effect.Effect<IntegrityReport, AuditLogError | CheckpointStoreError>;
  /** `verify`, recording an `audit.integrity.failed` event if anything mismatches. */
  readonly verifyAndRecord: Effect.Effect<IntegrityReport, AuditLogError | CheckpointStoreError>;
}

export class AuditIntegrity extends Context.Service<AuditIntegrity, AuditIntegrityService>()(
  "@repo/audit/AuditIntegrity",
) {}
