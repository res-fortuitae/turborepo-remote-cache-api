import { Schema } from "effect";

export class ExchangeError extends Schema.TaggedError<ExchangeError>()("ExchangeError", {
  status: Schema.Literals([403, 429, 503]),
  reason: Schema.String,
}) {}

export const denied = (reason: string) => new ExchangeError({ status: 403, reason });
export const unavailable = () => new ExchangeError({ status: 503, reason: "unavailable" });
