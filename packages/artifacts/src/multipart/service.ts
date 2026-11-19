import type { UploadedPart } from "@repo/api-spec";
import { Context, type Effect, type Redacted, type Stream } from "effect";
import type { MultipartError } from "./errors.ts";
import type { MultipartOwner, UploadTicket } from "./model.ts";

export class MultipartSecret extends Context.Service<MultipartSecret, Redacted.Redacted<string>>()(
  "@repo/artifacts/MultipartSecret",
) {}
export class MultipartBucket extends Context.Service<
  MultipartBucket,
  {
    create: (key: string, metadata: Record<string, string>) => Effect.Effect<string, unknown>;
    part: (
      ticket: UploadTicket,
      partNumber: number,
      body: Stream.Stream<Uint8Array, unknown>,
      size: number,
    ) => Effect.Effect<typeof UploadedPart.Type, unknown>;
    complete: (
      ticket: UploadTicket,
      parts: readonly (typeof UploadedPart.Type)[],
    ) => Effect.Effect<void, unknown>;
    abort: (ticket: UploadTicket) => Effect.Effect<void, unknown>;
    head: (
      key: string,
    ) => Effect.Effect<{ size: number; session?: string | undefined } | null, unknown>;
    remove: (key: string) => Effect.Effect<void, unknown>;
  }
>()("@repo/artifacts/MultipartBucket") {}

export class MultipartUploads extends Context.Service<
  MultipartUploads,
  {
    create: (
      owner: MultipartOwner,
      hash: string,
      size: number,
      metadata: Record<string, string>,
    ) => Effect.Effect<{ id: string; partSize: number; expiresAt: number }, MultipartError>;
    resolve: (
      id: string,
      owner: MultipartOwner,
      abort?: boolean,
    ) => Effect.Effect<UploadTicket, MultipartError>;
    part: (
      ticket: UploadTicket,
      number: number,
      body: Stream.Stream<Uint8Array, unknown>,
      size: number,
    ) => Effect.Effect<typeof UploadedPart.Type, MultipartError>;
    complete: (
      ticket: UploadTicket,
      parts: readonly (typeof UploadedPart.Type)[],
    ) => Effect.Effect<boolean, MultipartError>;
    abort: (ticket: UploadTicket) => Effect.Effect<void, MultipartError>;
    remove: (ticket: UploadTicket) => Effect.Effect<void, MultipartError>;
  }
>()("@repo/artifacts/MultipartUploads") {}
