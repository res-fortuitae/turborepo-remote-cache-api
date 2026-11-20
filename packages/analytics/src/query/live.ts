import { AnalyticsResponse, BadRequest } from "@repo/api-spec";
import { Database } from "@repo/db";
import { Effect, Layer, Schema } from "effect";
import { AnalyticsError } from "../emitter.ts";
import { decodeRange } from "./range.ts";
import { readUsage } from "./reads.ts";
import { buildReport } from "./report.ts";
import { AnalyticsQuery } from "./service.ts";

const decodeResponse = Schema.decodeUnknownEffect(AnalyticsResponse);

/** D1 only. The warehouse client is deliberately absent from this layer's requirements. */
export const AnalyticsQueryLive = Layer.effect(
  AnalyticsQuery,
  Effect.gen(function* () {
    const db = yield* Database;

    return {
      read: (selection, input) =>
        Effect.gen(function* () {
          const range = yield* decodeRange(selection, input);
          const reads = yield* readUsage(db, selection, range);

          return yield* decodeResponse(buildReport(selection, range, reads));
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof BadRequest || cause instanceof AnalyticsError
              ? cause
              : new AnalyticsError({ cause }),
          ),
        ),
    };
  }),
);
