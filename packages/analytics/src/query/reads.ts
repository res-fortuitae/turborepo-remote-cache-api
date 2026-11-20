import { type Database, schema } from "@repo/db";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { Effect } from "effect";
import { AnalyticsError } from "../emitter.ts";
import type { AnalyticsRange } from "./range.ts";
import type { AnalyticsSelection } from "./service.ts";

/** Reads every D1 source the report folds, failing when any exceeds the read budget. */
export const readUsage = (
  db: typeof Database.Service,
  selection: AnalyticsSelection,
  { granularity, from, to }: AnalyticsRange,
) =>
  Effect.gen(function* () {
    const table = granularity === "hour" ? schema.usageHourly : schema.usageDaily;
    const bucket = "hour" in table ? table.hour : table.day;

    const rows = yield* db.query("Analytics.read", (q) =>
      q
        .select({
          orgId: table.orgId,
          projectId: table.projectId,
          bucket,
          dimension: table.dimension,
          metrics: table.metrics,
          source: "source" in table ? table.source : sql<string>`'cache'`,
        })
        .from(table)
        .where(
          and(
            selection.orgId ? eq(table.orgId, selection.orgId) : undefined,
            selection.projectId ? eq(table.projectId, selection.projectId) : undefined,
            gte(bucket, from),
            lt(bucket, to),
          ),
        )
        .limit(20001),
    );

    const lite = yield* db.query("Analytics.lite", (q) =>
      q
        .select()
        .from(schema.rollup)
        .where(
          and(
            selection.orgId ? eq(schema.rollup.orgId, selection.orgId) : undefined,
            selection.projectId ? eq(schema.rollup.projectId, selection.projectId) : undefined,
            gte(schema.rollup.bucketStart, from),
            lt(schema.rollup.bucketStart, to),
          ),
        )
        .limit(20001),
    );

    const basinHours =
      granularity === "day"
        ? yield* db.query("Analytics.publishedHours", (q) =>
            q
              .select({
                orgId: schema.usageHourly.orgId,
                projectId: schema.usageHourly.projectId,
                hour: schema.usageHourly.hour,
              })
              .from(schema.usageHourly)
              .where(
                and(
                  selection.orgId ? eq(schema.usageHourly.orgId, selection.orgId) : undefined,
                  selection.projectId
                    ? eq(schema.usageHourly.projectId, selection.projectId)
                    : undefined,
                  eq(schema.usageHourly.source, "cache"),
                  eq(schema.usageHourly.dimension, ""),
                  gte(schema.usageHourly.hour, from),
                  lt(schema.usageHourly.hour, to),
                ),
              )
              .limit(20001),
          )
        : [];

    const storage = yield* db.query("Analytics.storage", (q) =>
      q
        .select()
        .from(schema.projectUsage)
        .where(
          and(
            selection.orgId ? eq(schema.projectUsage.orgId, selection.orgId) : undefined,
            selection.projectId
              ? eq(schema.projectUsage.projectId, selection.projectId)
              : undefined,
          ),
        )
        .limit(20001),
    );

    if (
      rows.length > 20000 ||
      lite.length > 20000 ||
      storage.length > 20000 ||
      basinHours.length > 20000
    )
      return yield* new AnalyticsError({ cause: "Analytics selection exceeds read budget" });

    return { rows, lite, basinHours, storage };
  });

export type UsageReads = Effect.Success<ReturnType<typeof readUsage>>;
