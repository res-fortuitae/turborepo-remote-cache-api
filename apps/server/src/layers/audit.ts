import { basinAuditHistory } from "./audit-history.ts";
import {
  AuditHistory,
  AuditHistoryDisabled,
  AuditQueryError,
  AuditIntegrityLive,
  AuditRetention,
  AuditLogLive,
  AuditLogD1Only,
  CheckpointStore,
  makeAuditSink,
  makeCheckpointStore,
} from "@repo/audit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { PlatformLayers } from "./platform.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings & PlatformLayers,
  "checkpointBucket" | "auditWriter" | "auditSqlSecret" | "env" | "databaseLayer" | "capabilities"
>;

/** Audit log, integrity jobs and the audit history reader. */
export const makeAuditLayers = ({
  checkpointBucket,
  auditWriter,
  auditSqlSecret,
  env,
  databaseLayer,
  capabilities,
}: Dependencies) => {
  const auditStreamEnabled = capabilities.auditHistory.enabled && Option.isSome(auditWriter);

  // Without Basin, audit rows stay in D1 (see docs/data-residency.md).
  const auditLayer = (
    auditStreamEnabled
      ? AuditLogLive.pipe(
          Layer.provide(
            makeAuditSink(
              (events) =>
                // SAFETY: the binding client captures its env at init and never reads RuntimeContext.
                auditWriter.value.send([...events]) as Effect.Effect<void, unknown>,
            ),
          ),
        )
      : AuditLogD1Only
  ).pipe(
    Layer.provide(Layer.succeed(AuditRetention, capabilities.auditRetentionDays * 86_400_000)),
  );

  const auditJobsLayer = AuditIntegrityLive.pipe(
    Layer.provideMerge(auditLayer),
    Layer.provide(
      Layer.effect(CheckpointStore, Effect.map(checkpointBucket.raw, makeCheckpointStore)),
    ),
    Layer.provide(databaseLayer),
  );

  const historyLayer = !capabilities.auditHistory.enabled
    ? AuditHistoryDisabled
    : Option.isSome(auditSqlSecret) && env.AUDIT_SQL_ACCOUNT && env.AUDIT_SQL_BUCKET
      ? Layer.unwrap(
          Effect.map(auditSqlSecret.value, (secret) =>
            basinAuditHistory(env.AUDIT_SQL_ACCOUNT!, env.AUDIT_SQL_BUCKET!, secret),
          ),
        )
      : Layer.succeed(AuditHistory, {
          read: () =>
            Effect.fail(new AuditQueryError({ cause: "Audit history is not configured" })),
        });

  return {
    auditStreamEnabled,
    auditLayer,
    auditJobsLayer,
    historyLayer,
  };
};

export type AuditLayers = ReturnType<typeof makeAuditLayers>;
