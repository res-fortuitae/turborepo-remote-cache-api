import { Schema } from "effect";

export class QuotaBusy extends Schema.TaggedError<QuotaBusy>()("QuotaBusy", {}) {}
export class QuotaExceeded extends Schema.TaggedError<QuotaExceeded>()("QuotaExceeded", {}) {}
export class QuotaUnavailable extends Schema.TaggedError<QuotaUnavailable>()(
  "QuotaUnavailable",
  {},
) {}
