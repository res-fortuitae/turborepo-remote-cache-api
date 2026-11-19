import * as Cloudflare from "@alchemy.run/cloudflare";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { infraConfig, planOnly } from "./config.ts";

const DAY_SECONDS = 60 * 60 * 24;

/** R2 bucket holding Turborepo cache artifacts, keyed by `<team>/<hash>`. */
export const ArtifactBucket = Cloudflare.R2.Bucket(
  "Artifacts",
  planOnly(
    Effect.gen(function* () {
      const config = yield* infraConfig;

      return {
        jurisdiction: config.jurisdiction,
        lifecycleRules: [
          {
            id: "expire-old-artifacts",
            deleteObjectsTransition: {
              condition: {
                type: "Age" as const,
                maxAge: DAY_SECONDS * config.artifactRetentionDays,
              },
            },
          },
          {
            id: "abort-stale-multipart-uploads",
            abortMultipartUploadsTransition: {
              condition: { type: "Age" as const, maxAge: DAY_SECONDS },
            },
          },
        ],
      };
    }),
  ),
).pipe(RemovalPolicy.destroy());

/** Reserved for operator backups; no automatic backup job is installed. */
export const BackupBucket = Cloudflare.R2.Bucket(
  "Backups",
  planOnly(Effect.map(infraConfig, ({ jurisdiction }) => ({ jurisdiction }))),
);

/** Checkpoints outlive the D1 window and the audit stream's own compaction. */
export const AUDIT_CHECKPOINT_RETENTION_DAYS = 400;

/**
 * Daily audit chain checkpoints (STV-482). Separate from the audit Iceberg
 * catalog, whose compaction rewrites files. The lock makes every object under
 * `checkpoints/` write-once for the retention period, whoever signs the request.
 */
export const AuditCheckpointBucket = Cloudflare.R2.Bucket(
  "AuditCheckpoints",
  planOnly(
    Effect.gen(function* () {
      const { jurisdiction } = yield* infraConfig;

      return {
        jurisdiction,
        locks: [
          {
            id: "checkpoints-write-once",
            enabled: true,
            prefix: "checkpoints/",
            condition: {
              type: "Age" as const,
              maxAgeSeconds: DAY_SECONDS * AUDIT_CHECKPOINT_RETENTION_DAYS,
            },
          },
        ],
      };
    }),
  ),
);

/**
 * Caches only: auth secondary storage, JWKS, analytics drill-downs. Every
 * value must be rebuildable from D1, R2, or an upstream source (STV-483).
 */
export const CacheNamespace = Cloudflare.KV.Namespace("Cache").pipe(RemovalPolicy.destroy());
