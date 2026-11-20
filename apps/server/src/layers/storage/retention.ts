import { ProjectRetentionRules } from "@repo/projects";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { StorageDependencies } from "./dependencies.ts";

/** R2 lifecycle rules for project retention, or nothing when the lifecycle token is not configured. */
export const makeRetentionRulesLayer = ({
  lifecycleToken,
  env,
  coordinator,
}: Pick<StorageDependencies, "lifecycleToken" | "env" | "coordinator">) =>
  Option.isSome(lifecycleToken) && env.R2_LIFECYCLE_ACCOUNT_ID && env.R2_LIFECYCLE_BUCKET
    ? Layer.effect(
        ProjectRetentionRules,
        Effect.map(lifecycleToken.value.raw, (secret) => ({
          sync: (projectId: string, prefix: string, days: number) =>
            Effect.gen(function* () {
              const token = yield* Effect.tryPromise(() => secret.get());
              const mutate = coordinator.getByName(
                `lifecycle:${env.R2_LIFECYCLE_ACCOUNT_ID}:${env.R2_LIFECYCLE_BUCKET}`,
              ).mutateLifecycle!;
              return yield* mutate({
                accountId: env.R2_LIFECYCLE_ACCOUNT_ID!,
                bucketName: env.R2_LIFECYCLE_BUCKET!,
                jurisdiction: env.R2_LIFECYCLE_JURISDICTION,
                token,
                projectId,
                prefix,
                days,
              });
            }),
          remove: (projectId: string) =>
            Effect.gen(function* () {
              const token = yield* Effect.tryPromise(() => secret.get());
              const ok = yield* coordinator.getByName(
                `lifecycle:${env.R2_LIFECYCLE_ACCOUNT_ID}:${env.R2_LIFECYCLE_BUCKET}`,
              ).mutateLifecycle!({
                accountId: env.R2_LIFECYCLE_ACCOUNT_ID!,
                bucketName: env.R2_LIFECYCLE_BUCKET!,
                jurisdiction: env.R2_LIFECYCLE_JURISDICTION,
                token,
                projectId,
              });
              if (!ok) return yield* Effect.fail(new Error("Lifecycle removal failed"));
              return true;
            }),
        })),
      )
    : Layer.empty;
