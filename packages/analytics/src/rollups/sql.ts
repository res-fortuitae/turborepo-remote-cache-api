import { Schema } from "effect";

const count = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));

export const RollupRow = Schema.Struct({
  org_id: Schema.NonEmptyString,
  project_id: Schema.NonEmptyString,
  hour: Schema.String,
  dimension: Schema.String,
  requests: count,
  remoteHits: count,
  remoteMisses: count,
  timeSavedMs: count,
  bytesServed: count,
  bytesUploaded: count,
  uniqueSessions: count,
  ciRequests: count,
  localRequests: count,
  edgeHits: count,
  edgeMisses: count,
});

export const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(RollupRow).check(Schema.isMaxLength(2_000)),
);

export type RollupCursor = Pick<
  typeof RollupRow.Type,
  "org_id" | "project_id" | "hour" | "dimension"
>;
const cursorFields = ["org_id", "project_id", "hour", "dimension"] as const;

/** Globally ordered pages, independent of tenant count. */
export const rollupSql = (
  kind: "cache" | "artifact",
  from: number,
  to: number,
  after?: RollupCursor,
) => {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from >= to ||
    to - from > 3 * 3_600_000
  )
    throw new Error("Invalid rollup window");
  const start = new Date(from).toISOString();
  const end = new Date(to).toISOString();

  const columns =
    kind === "cache"
      ? "session_id, source, event, duration_ms, repo_id, ref"
      : "operation, status, bytes, edge_cache";

  const metrics =
    kind === "cache"
      ? `SUM(CASE WHEN source = 'REMOTE' THEN 1.0/sample_rate ELSE 0 END) AS requests,
       SUM(CASE WHEN source = 'REMOTE' AND event = 'HIT' THEN 1.0/sample_rate ELSE 0 END) AS "remoteHits",
       SUM(CASE WHEN source = 'REMOTE' AND event = 'MISS' THEN 1.0/sample_rate ELSE 0 END) AS "remoteMisses",
       SUM(CASE WHEN source = 'REMOTE' AND event = 'HIT' THEN duration_ms/sample_rate ELSE 0 END) AS "timeSavedMs",
       0 AS "bytesServed", 0 AS "bytesUploaded", approx_distinct(session_id) AS "uniqueSessions",
       SUM(CASE WHEN ci_provider <> 'local' THEN 1.0/sample_rate ELSE 0 END) AS "ciRequests",
       SUM(CASE WHEN ci_provider = 'local' THEN 1.0/sample_rate ELSE 0 END) AS "localRequests",
       0 AS "edgeHits", 0 AS "edgeMisses"`
      : `0 AS requests, 0 AS "remoteHits", 0 AS "remoteMisses", 0 AS "timeSavedMs",
       SUM(CASE WHEN operation = 'GET' AND status >= 200 AND status < 300 THEN bytes/sample_rate ELSE 0 END) AS "bytesServed",
       SUM(CASE WHEN operation = 'PUT' AND status = 202 THEN bytes/sample_rate ELSE 0 END) AS "bytesUploaded",
       0 AS "uniqueSessions", 0 AS "ciRequests", 0 AS "localRequests",
       SUM(CASE WHEN operation = 'GET' AND edge_cache = 'HIT' THEN 1.0/sample_rate ELSE 0 END) AS "edgeHits",
       SUM(CASE WHEN operation = 'GET' AND edge_cache = 'MISS' THEN 1.0/sample_rate ELSE 0 END) AS "edgeMisses"`;

  // Totals and provider/repository/ref dimensions share the deduplicated source CTE.
  const dimension =
    kind === "cache"
      ? `concat('provider:', ci_provider, '|repo:', coalesce(repo_id, ''), '|ref:', coalesce(ref, ''))`
      : `concat('provider:', ci_provider)`;

  const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
  const seek = after
    ? "WHERE " +
      cursorFields
        .map(
          (field, index) =>
            "(" +
            [
              ...cursorFields.slice(0, index).map((key) => key + " = " + literal(after[key])),
              field + " > " + literal(after[field]),
            ].join(" AND ") +
            ")",
        )
        .join(" OR ")
    : "";

  return `WITH dedup AS (
    SELECT event_id, ts, org_id, project_id, ci_provider, sample_rate, ${columns}
    FROM analytics.${kind === "cache" ? "cache_events" : "artifact_ops"}
    WHERE day >= '${start.slice(0, 10)}' AND day <= '${end.slice(0, 10)}'
      AND ts >= '${start}' AND ts < '${end}' AND sample_rate > 0 AND sample_rate <= 1
    QUALIFY ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY ts) = 1
  ), aggregated AS (
  SELECT org_id, project_id, concat(substring(ts, 1, 13), ':00:00.000Z') AS hour, '' AS dimension, ${metrics}
  FROM dedup GROUP BY org_id, project_id, substring(ts, 1, 13)
  UNION ALL
  SELECT org_id, project_id, concat(substring(ts, 1, 13), ':00:00.000Z') AS hour, ${dimension} AS dimension, ${metrics}
  FROM dedup GROUP BY org_id, project_id, substring(ts, 1, 13), ${dimension}
  )
  SELECT org_id, project_id, hour, dimension, requests, "remoteHits", "remoteMisses", "timeSavedMs", "bytesServed", "bytesUploaded", "uniqueSessions", "ciRequests", "localRequests", "edgeHits", "edgeMisses" FROM aggregated ${seek}
  ORDER BY org_id, project_id, hour, dimension
  LIMIT 2000`;
};
