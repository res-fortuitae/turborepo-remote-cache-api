import { AnalyticsQuery as QuerySchema, BadRequest } from "@repo/api-spec";
import { Effect, Schema } from "effect";
import type { AnalyticsSelection } from "./service.ts";

const decodeQuery = Schema.decodeUnknownEffect(QuerySchema);

export interface AnalyticsRange {
  readonly granularity: (typeof QuerySchema.Type)["granularity"];
  readonly from: number;
  readonly to: number;
  readonly step: number;
}

/** Decodes the requested range and rejects unaligned or oversized windows. */
export const decodeRange = (selection: AnalyticsSelection, input: unknown) =>
  Effect.gen(function* () {
    const query = yield* decodeQuery(input).pipe(
      Effect.mapError(() => new BadRequest({ message: "Invalid analytics range" })),
    );

    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    const step = query.granularity === "hour" ? 3_600_000 : 86_400_000;

    if (
      from >= to ||
      to - from > 31 * 86_400_000 ||
      from % step ||
      to % step ||
      (selection.projectId && !selection.orgId)
    )
      return yield* new BadRequest({
        message: "Use aligned UTC bucket boundaries and a range of at most 31 days",
      });

    return { granularity: query.granularity, from, to, step } satisfies AnalyticsRange;
  });
