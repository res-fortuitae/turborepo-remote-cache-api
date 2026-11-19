import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as RemovalPolicy from "alchemy/RemovalPolicy";

export interface InfraSettings {
  readonly stage: string;
  /** Applied to every bucket and to D1 at creation. Undefined means automatic. */
  readonly jurisdiction: "eu" | "fedramp" | undefined;
  readonly artifactRetentionDays: number;
  readonly auditHistoryEnabled?: boolean;
  readonly analyticsInfrastructureEnabled?: boolean;
}

/**
 * Build-time inputs, resolved from deploy.config.ts by the root composition.
 * A Reference rather than a Service: the Worker yields these resources in its
 * init phase, which Alchemy also runs in the runtime where nothing provides it.
 */
export const InfraConfig = Context.Reference<InfraSettings | undefined>("@repo/infra/InfraConfig", {
  defaultValue: () => undefined,
});

export const infraConfig = Effect.gen(function* () {
  const config = yield* InfraConfig;

  if (config === undefined) {
    return yield* Effect.die(new Error("InfraConfig must be provided by alchemy.run.ts"));
  }

  return config;
});

/** Only explicitly named preview/PR stages are disposable; unknown stages fail closed. */
export const retainStatefulResources = (
  stage: string,
  stages: { readonly production: string; readonly staging: string },
) =>
  RemovalPolicy.retain(
    stage === stages.production ||
      stage === stages.staging ||
      !/^(?:preview-.+|pr-\d+(?:-.+)?)$/.test(stage),
  );

/**
 * Resource props are evaluated in the deployed Worker too, where neither
 * deploy.config.ts nor the deploy environment exists. Only bindings' logical
 * ids matter there, so props resolve to an empty placeholder.
 */
export const planOnly = <A, R>(props: Effect.Effect<A, never, R>) =>
  Effect.suspend(() =>
    globalThis.__ALCHEMY_RUNTIME__
      ? // SAFETY: Alchemy ignores resource props inside the Worker runtime.
        Effect.succeed({} as A)
      : props,
  );
