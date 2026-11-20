import { addMetrics, type Metrics } from "../metrics.ts";
import { breakdownIds, empty, rates } from "./aggregate.ts";
import type { AnalyticsRange } from "./range.ts";
import type { UsageReads } from "./reads.ts";
import type { AnalyticsSelection } from "./service.ts";

/** Folds the D1 reads into totals, a gap-filled series and the top breakdowns. */
export const buildReport = (
  selection: AnalyticsSelection,
  { granularity, from, to, step }: AnalyticsRange,
  { rows, lite, basinHours, storage }: UsageReads,
) => {
  const totals = empty();
  const series = new Map<number, Metrics>();

  const breakdowns = new Map<
    string,
    { id: string; kind: "org" | "project" | "dimension"; metrics: Metrics }
  >();

  const published = new Set<string>();

  const identity = (org: string, project: string, bucket: number) =>
    JSON.stringify([org, project, bucket]);

  const add = (org: string, project: string, bucket: number, metrics: Metrics) => {
    addMetrics(totals, metrics);
    const point = series.get(bucket) ?? empty();
    addMetrics(point, metrics);
    series.set(bucket, point);

    for (const [kind, id] of breakdownIds(selection, org, project)) {
      const key = JSON.stringify([kind, id]);
      const entry = breakdowns.get(key) ?? { id, kind, metrics: empty() };
      addMetrics(entry.metrics, metrics);
      breakdowns.set(key, entry);
    }
  };

  for (const row of rows) {
    if (row.dimension !== "") {
      if (selection.projectId) {
        const key = `dimension:${row.dimension}`;

        const entry = breakdowns.get(key) ?? {
          id: row.dimension,
          kind: "dimension" as const,
          metrics: empty(),
        };

        addMetrics(entry.metrics, row.metrics);
        breakdowns.set(key, entry);
      }

      continue;
    }

    if (row.source === "cache") published.add(identity(row.orgId, row.projectId, row.bucket));
    add(row.orgId, row.projectId, row.bucket, row.metrics);
  }

  if (granularity === "day") {
    published.clear();

    for (const row of basinHours) published.add(identity(row.orgId, row.projectId, row.hour));
  }

  // Lite is retained for deployments without Basin. Published Basin buckets take precedence.
  for (const row of lite) {
    const bucket = Math.floor(row.bucketStart / step) * step;

    if (
      published.has(identity(row.orgId, row.projectId, row.bucketStart)) &&
      !["evictions", "evictedBytes"].includes(row.metric)
    )
      continue;

    if (
      ![
        "requests",
        "remoteHits",
        "remoteMisses",
        "timeSavedMs",
        "evictions",
        "evictedBytes",
      ].includes(row.metric)
    )
      continue;
    add(row.orgId, row.projectId, bucket, { [row.metric]: row.value });
  }

  for (const row of storage) {
    totals.storageBytes = (totals.storageBytes ?? 0) + row.bytes;

    for (const [kind, id] of breakdownIds(selection, row.orgId, row.projectId)) {
      const key = JSON.stringify([kind, id]);
      const entry = breakdowns.get(key) ?? { id, kind, metrics: empty() };
      entry.metrics.storageBytes = (entry.metrics.storageBytes ?? 0) + row.bytes;
      breakdowns.set(key, entry);
    }
  }

  for (let bucket = from; bucket < to; bucket += step)
    if (!series.has(bucket)) series.set(bucket, empty());

  // Storage is a gauge, not a counter. Carry each project's last observed
  // size forward within the range; never sum snapshots across hours.
  const snapshots = lite
    .filter((row) => row.metric === "storageBytes")
    .sort((a, b) => a.bucketStart - b.bucketStart);
  const latest = new Map<string, number>();
  const observed = new Set<number>();
  let snapshotIndex = 0;
  for (const [bucket, metrics] of [...series.entries()].sort(([a], [b]) => a - b)) {
    while (
      snapshotIndex < snapshots.length &&
      snapshots[snapshotIndex]!.bucketStart < bucket + step
    ) {
      const row = snapshots[snapshotIndex++]!;
      latest.set(JSON.stringify([row.orgId, row.projectId]), row.value);
    }
    if (
      storage.length > 0 &&
      storage.every((row) => latest.has(JSON.stringify([row.orgId, row.projectId])))
    ) {
      metrics.storageBytes = [...latest.values()].reduce((sum, value) => sum + value, 0);
      observed.add(bucket);
    }
  }

  return {
    totals: rates(totals),
    series: [...series.entries()]
      .sort(([a], [b]) => a - b)
      .map(([bucket, metrics]) => ({
        ts: new Date(bucket).toISOString(),
        ...rates(metrics),
        storageObserved: observed.has(bucket),
      })),
    breakdowns: [...breakdowns.values()]
      .sort(
        (a, b) =>
          (b.metrics.bytesServed ?? 0) +
          (b.metrics.storageBytes ?? 0) -
          ((a.metrics.bytesServed ?? 0) + (a.metrics.storageBytes ?? 0)),
      )
      .slice(0, 100)
      .map(({ id, kind, metrics }) => ({ id, kind, ...rates(metrics) })),
  };
};
