import { Database } from "@repo/db";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AuditLog, AuditRetention } from "../audit-log/service.ts";
import { CheckpointStore } from "./checkpoint-store.ts";
import { createCheckpointWriter } from "./checkpoints.ts";
import { createIntegrityQueries } from "./queries.ts";
import { AuditIntegrity } from "./service.ts";
import { createIntegrityVerify } from "./verify.ts";
import { createChainWalk } from "./walk.ts";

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

    const queries = createIntegrityQueries(database);
    const walk = createChainWalk(queries.query, retention);
    const verify = createIntegrityVerify(store, queries.heads, walk, retention);

    return {
      writeCheckpoints: createCheckpointWriter(store, queries),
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
