export const fields = [
  "evictions",
  "evictedBytes",
  "requests",
  "remoteHits",
  "remoteMisses",
  "timeSavedMs",
  "bytesServed",
  "bytesUploaded",
  "uniqueSessions",
  "ciRequests",
  "localRequests",
  "edgeHits",
  "edgeMisses",
] as const;

export type Metrics = Record<string, number>;

export const addMetrics = (target: Metrics, source: Metrics) => {
  for (const field of fields) target[field] = (target[field] ?? 0) + (source[field] ?? 0);

  return target;
};
