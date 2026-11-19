import { Database, schema } from "@repo/db";
import { and, gte, lt } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import { AnalyticsError } from "../emitter.ts";
import { addMetrics, fields } from "../metrics.ts";
import { BasinSqlClient } from "../sql-client.ts";
import { type RollupCursor, RollupRow, decodeRows, rollupSql } from "./sql.ts";

export class AnalyticsRollups extends Context.Service<
  AnalyticsRollups,
  {
    readonly hourly: Effect.Effect<void, AnalyticsError>;
    readonly daily: Effect.Effect<void, AnalyticsError>;
  }
>()("@repo/analytics/AnalyticsRollups") {}

export const AnalyticsRollupsLive = Layer.effect(
  AnalyticsRollups,
  Effect.gen(function* () {
    const db = yield* Database;
    const sqlClient = yield* BasinSqlClient;

    const rebuildDaily = (from: number, to: number) =>
      Effect.gen(function* () {
        const rows = yield* db.query("Analytics.daily.read", (q) =>
          q
            .select()
            .from(schema.usageHourly)
            .where(and(gte(schema.usageHourly.hour, from), lt(schema.usageHourly.hour, to))),
        );

        const grouped = new Map<string, typeof schema.usageDaily.$inferInsert>();

        for (const row of rows) {
          const day = Math.floor(row.hour / 86_400_000) * 86_400_000;
          const key = JSON.stringify([row.orgId, row.projectId, day, row.dimension]);

          const entry = grouped.get(key) ?? {
            orgId: row.orgId,
            projectId: row.projectId,
            day,
            dimension: row.dimension,
            metrics: {},
          };

          addMetrics(entry.metrics, row.metrics);
          grouped.set(key, entry);
        }

        // Keep all totals and the top 20 dimensions per project/day. Replacing removes stale top-N rows.
        const totals = [...grouped.values()].filter((row) => row.dimension === "");

        const dimensions = [...grouped.values()]
          .filter((row) => row.dimension !== "")
          .sort(
            (a, b) =>
              (b.metrics.requests ?? 0) +
              (b.metrics.bytesServed ?? 0) -
              ((a.metrics.requests ?? 0) + (a.metrics.bytesServed ?? 0)),
          );

        const counts = new Map<string, number>();

        for (const row of dimensions) {
          const key = JSON.stringify([row.orgId, row.projectId, row.day]);
          const count = counts.get(key) ?? 0;

          if (count < 20) totals.push(row);
          counts.set(key, count + 1);
        }

        // A single transaction replaces the window, including groups that have become empty.
        yield* db.batch((q) => [
          q
            .delete(schema.usageDaily)
            .where(and(gte(schema.usageDaily.day, from), lt(schema.usageDaily.day, to))),
          ...Array.from({ length: Math.ceil(totals.length / 15) }, (_, index) =>
            q.insert(schema.usageDaily).values(totals.slice(index * 15, index * 15 + 15)),
          ),
        ]);
      });

    return {
      hourly: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const to = Math.floor(now / 3_600_000) * 3_600_000;
        const from = to - 3 * 3_600_000;

        // Validate both complete responses before mutating either source's D1 window.
        const results = yield* Effect.forEach(
          ["cache", "artifact"] as const,
          (kind) =>
            Effect.gen(function* () {
              const rows: (typeof RollupRow.Type)[] = [];
              let after: RollupCursor | undefined;
              while (true) {
                const page = yield* sqlClient
                  .query(rollupSql(kind, from, to, after))
                  .pipe(Effect.flatMap(decodeRows));
                rows.push(...page);
                if (page.length < 2000) return rows;
                after = page[page.length - 1]!;
              }
            }),
          { concurrency: 1 },
        );

        const rows: (typeof schema.usageHourly.$inferInsert)[] = [];

        for (const [index, source] of (["cache", "artifact"] as const).entries()) {
          for (const row of results[index]!) {
            const hour = Date.parse(row.hour);

            if (!Number.isFinite(hour) || hour < from || hour >= to || hour % 3_600_000 !== 0)
              return yield* new AnalyticsError({ cause: "Invalid warehouse hour" });
            rows.push({
              orgId: row.org_id,
              projectId: row.project_id,
              hour,
              source,
              dimension: row.dimension,
              metrics: Object.fromEntries(
                fields.map((field) => [
                  field,
                  field === "evictions" || field === "evictedBytes" ? 0 : Math.round(row[field]),
                ]),
              ),
            });
          }
        }

        yield* db.batch((q) => [
          q
            .delete(schema.usageHourly)
            .where(and(gte(schema.usageHourly.hour, from), lt(schema.usageHourly.hour, to))),
          ...Array.from({ length: Math.ceil(rows.length / 15) }, (_, index) =>
            q.insert(schema.usageHourly).values(rows.slice(index * 15, index * 15 + 15)),
          ),
        ]);
        yield* rebuildDaily(
          Math.floor(from / 86_400_000) * 86_400_000,
          Math.ceil(to / 86_400_000) * 86_400_000,
        );
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof AnalyticsError ? cause : new AnalyticsError({ cause }),
        ),
      ),
      daily: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const to = Math.floor(now / 86_400_000) * 86_400_000;
        yield* rebuildDaily(to - 2 * 86_400_000, to);
      }).pipe(Effect.mapError((cause) => new AnalyticsError({ cause }))),
    };
  }),
);
