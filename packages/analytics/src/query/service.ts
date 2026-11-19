import type { AnalyticsResponse, BadRequest } from "@repo/api-spec";
import { Context, type Effect } from "effect";
import type { AnalyticsError } from "../emitter.ts";

export interface AnalyticsSelection {
  readonly orgId?: string;
  readonly projectId?: string;
}

export class AnalyticsQuery extends Context.Service<
  AnalyticsQuery,
  {
    readonly read: (
      selection: AnalyticsSelection,
      input: unknown,
    ) => Effect.Effect<AnalyticsResponse, BadRequest | AnalyticsError>;
  }
>()("@repo/analytics/AnalyticsQuery") {}
