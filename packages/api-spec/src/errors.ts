import * as Schema from "effect/Schema";

/**
 * Every API error has a readable message and may carry a specific machine
 * code; without one, the transport sends the code for its type.
 */
const fields = { message: Schema.String, code: Schema.optional(Schema.String) };

export class BadRequest extends Schema.TaggedError<BadRequest>()("BadRequest", fields) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", fields) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", fields) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", fields) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", fields) {}

export class RateLimited extends Schema.TaggedError<RateLimited>()("RateLimited", fields) {}

export class InternalError extends Schema.TaggedError<InternalError>()("InternalError", fields) {}

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  fields,
) {}
