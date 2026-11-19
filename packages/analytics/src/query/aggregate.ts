import type { Metrics } from "../metrics.ts";
import type { AnalyticsSelection } from "./service.ts";

export const breakdownIds = (
  selection: AnalyticsSelection,
  org: string,
  project: string,
): ReadonlyArray<readonly ["org" | "project", string]> =>
  selection.orgId
    ? [["project", project]]
    : [
        ["org", org],
        ["project", project],
      ];

export const empty = (): Metrics => ({
  evictions: 0,
  evictedBytes: 0,
  requests: 0,
  remoteHits: 0,
  remoteMisses: 0,
  timeSavedMs: 0,
  bytesServed: 0,
  bytesUploaded: 0,
  storageBytes: 0,
  uniqueSessions: 0,
  ciRequests: 0,
  localRequests: 0,
  edgeHits: 0,
  edgeMisses: 0,
});

export const rates = (metrics: Metrics) => ({
  ...empty(),
  ...metrics,
  hitRate:
    (metrics.remoteHits ?? 0) / ((metrics.remoteHits ?? 0) + (metrics.remoteMisses ?? 0) || 1),
  edgeCacheHitRate:
    (metrics.edgeHits ?? 0) / ((metrics.edgeHits ?? 0) + (metrics.edgeMisses ?? 0) || 1),
});
