import { Schema } from "effect";

export const UploadTicket = Schema.Struct({
  uploadId: Schema.String,
  key: Schema.String,
  orgId: Schema.String,
  projectId: Schema.String,
  credentialId: Schema.String,
  hash: Schema.String,
  size: Schema.Int,
  generation: Schema.Int,
  expiresAt: Schema.Number,
  session: Schema.String,
  quotaReservation: Schema.optional(Schema.String),
  provenance: Schema.Record(Schema.String, Schema.String),
});
export type UploadTicket = typeof UploadTicket.Type;
export interface MultipartOwner {
  orgId: string;
  projectId: string;
  credentialId: string;
  generation: number;
  maxBytes: number;
  quotaReservation?: string;
  expiresAt?: number;
}
