import { AuditEvent } from "@repo/api-spec";
import { AlchemyContext } from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { infraConfig } from "./config.ts";

/** Audit events ingested by Basin Pipelines (STV-459). Records are validated against `AuditEvent`. */
export const AuditStream = Cloudflare.Basin.Stream("AuditStream", { schema: AuditEvent });

/**
 * Whether this deployment exports audit events to Basin. Basin Catalog needs
 * the default jurisdiction, and the sink needs a catalog API token.
 */
export const auditBasinEnabled = (settings: {
  readonly dev: boolean;
  readonly jurisdiction: string | undefined;
  readonly catalogToken: boolean;
}) => !settings.dev && settings.jurisdiction === undefined && settings.catalogToken;

/** Iceberg catalog storage for audit only, so its access and retention stay separate from analytics. */
export const AuditCatalogBucket = Cloudflare.R2.Bucket("AuditCatalog", {});

const planAuditBasin = Effect.gen(function* () {
  const { dev } = yield* AlchemyContext;

  // Basin's resource providers are cloud-only. Never provision them during dev.
  if (dev) return Option.none();

  const { jurisdiction, auditHistoryEnabled } = yield* infraConfig;

  if (auditHistoryEnabled !== true) return Option.none();
  const token = yield* Config.option(Config.Redacted("BASIN_CATALOG_TOKEN")).pipe(Effect.orDie);

  if (Option.isNone(token) || !auditBasinEnabled({ dev, jurisdiction, catalogToken: true }))
    return Option.none();

  const bucket = yield* AuditCatalogBucket;

  // Resource FQNs are unique across types; keep the existing bucket's ID.
  const catalog = yield* Cloudflare.Basin.Catalog("AuditDataCatalog", {
    bucket,
    compaction: { state: "enabled", targetSizeMb: "128" },
    snapshotExpiration: { state: "enabled", maxSnapshotAge: "7d", minSnapshotsToKeep: 10 },
  });

  const stream = yield* AuditStream;

  // Cloudflare creates `audit.audit_log` with the sink. Kept forever; see ADR 0005.
  const sink = yield* Cloudflare.Basin.Sink("AuditLogTable", {
    type: "basin_catalog",
    catalog,
    table: { namespace: "audit", name: "audit_log" },
    token: token.value,
  });

  // Validation only: the stream schema rejects malformed records.
  yield* Cloudflare.Basin.Pipeline("AuditPipeline", {
    sql: Output.interpolate`INSERT INTO ${sink.name} SELECT * FROM ${stream.name}`,
  });

  return Option.some(stream);
});

/**
 * The audit stream, or none where Basin export is disabled. Inside the Worker
 * it is always the declaration; the Worker checks `AUDIT_STREAM_ENABLED`.
 */
export const AuditBasin = Effect.suspend(() =>
  globalThis.__ALCHEMY_RUNTIME__ ? Effect.map(AuditStream, Option.some) : planAuditBasin,
);
