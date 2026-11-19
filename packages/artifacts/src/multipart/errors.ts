import { Schema } from "effect";

export class MultipartError extends Schema.TaggedError<MultipartError>()("MultipartError", {
  status: Schema.Number,
  message: Schema.String,
}) {}
export const invalid = (message: string) => new MultipartError({ status: 400, message });
export const unavailable = () =>
  new MultipartError({ status: 503, message: "Multipart storage unavailable" });
