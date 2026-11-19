import { Context, Effect, Schema } from "effect";

/** Application supplies Coordinator operations without making auth depend on coordinator. */
export class ApiKeyEpochs extends Context.Service<
  ApiKeyEpochs,
  {
    readonly read: (scope: string) => Effect.Effect<number, unknown>;
    readonly bump: (scope: string) => Effect.Effect<number, unknown>;
  }
>()("@repo/auth/ApiKeyEpochs") {}

export class ApiKeyBackground extends Context.Service<
  ApiKeyBackground,
  {
    readonly run: (task: Promise<void>) => void;
  }
>()("@repo/auth/ApiKeyBackground") {}

export const VerifiedApiKey = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  projectId: Schema.String,
  scope: Schema.Literals(["read", "read write"]),
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
  orgEpoch: Schema.Number,
  projectEpoch: Schema.Number,
});
export type VerifiedApiKey = typeof VerifiedApiKey.Type;

export class ApiKeyVerificationError extends Schema.TaggedError<ApiKeyVerificationError>()(
  "ApiKeyVerificationError",
  { cause: Schema.Unknown },
) {}

/** Read-only adapter consumed by @repo/credentials; no Better Auth types cross this port. */
export class ApiKeyLookup extends Context.Service<
  ApiKeyLookup,
  {
    readonly verify: (key: string) => Effect.Effect<VerifiedApiKey, ApiKeyVerificationError>;
  }
>()("@repo/auth/ApiKeyLookup") {}
