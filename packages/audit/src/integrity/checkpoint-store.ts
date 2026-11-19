import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

/** A chain's head on a given UTC day. `count` is the head's sequence number. */
export const Checkpoint = Schema.Struct({
  scope: Schema.NonEmptyString,
  lastId: Schema.NonEmptyString,
  lastHash: Schema.NonEmptyString,
  count: Schema.Int,
  date: Schema.String,
  exportedPrefix: Schema.optional(Schema.Struct({ count: Schema.Int, latestTs: Schema.Number })),
});

export type Checkpoint = typeof Checkpoint.Type;

export class CheckpointStoreError extends Schema.TaggedError<CheckpointStoreError>()(
  "CheckpointStoreError",
  { cause: Schema.Unknown },
) {}

/** Write-once checkpoint storage; the live store is a locked R2 bucket. */
export interface CheckpointStoreService {
  /** Stores a checkpoint. Identical retries succeed; conflicting writes fail. */
  readonly put: (checkpoint: Checkpoint) => Effect.Effect<void, CheckpointStoreError>;
  readonly list: Effect.Effect<readonly Checkpoint[], CheckpointStoreError>;
}

export class CheckpointStore extends Context.Service<CheckpointStore, CheckpointStoreService>()(
  "@repo/audit/CheckpointStore",
) {}

/** The R2 bucket operations the checkpoint store uses. */
export interface CheckpointBucket {
  readonly put: (
    key: string,
    value: string,
    options: { readonly onlyIf: { readonly etagDoesNotMatch: string } },
  ) => Promise<object | null>;
  readonly get: (key: string) => Promise<{ readonly text: () => Promise<string> } | null>;
  readonly list: (options: { readonly prefix: string; readonly cursor?: string }) => Promise<{
    readonly objects: readonly { readonly key: string }[];
    readonly truncated: boolean;
    readonly cursor?: string;
  }>;
}

/** Objects under this prefix are covered by the bucket's lock rule. */
export const CHECKPOINT_PREFIX = "checkpoints/";

export const checkpointKey = (checkpoint: Pick<Checkpoint, "date" | "scope">) =>
  `${CHECKPOINT_PREFIX}${checkpoint.date}/${checkpoint.scope}.json`;

const decodeCheckpoint = Schema.decodeUnknownEffect(Schema.fromJsonString(Checkpoint));

export const makeCheckpointStore = (bucket: CheckpointBucket): CheckpointStoreService => {
  const attempt = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new CheckpointStoreError({ cause }) });

  return {
    put: Effect.fn("CheckpointStore.put")(function* (checkpoint) {
      // Create-only; the bucket lock also rejects overwrites.
      const stored = yield* attempt(() =>
        bucket.put(checkpointKey(checkpoint), JSON.stringify(checkpoint), {
          onlyIf: { etagDoesNotMatch: "*" },
        }),
      );

      if (stored === null) {
        const existing = yield* attempt(() => bucket.get(checkpointKey(checkpoint)));
        const content = existing === null ? null : yield* attempt(() => existing.text());

        if (content !== JSON.stringify(checkpoint))
          return yield* new CheckpointStoreError({ cause: "Checkpoint content conflicts" });
      }
    }),
    list: Effect.gen(function* () {
      const keys: string[] = [];
      let cursor: string | undefined;

      do {
        const page = yield* attempt(() => bucket.list({ prefix: CHECKPOINT_PREFIX, cursor }));
        keys.push(...page.objects.map((object) => object.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);

      return yield* Effect.forEach(keys, (key) =>
        Effect.gen(function* () {
          const object = yield* attempt(() => bucket.get(key));

          if (object === null)
            return yield* new CheckpointStoreError({ cause: `Checkpoint ${key} vanished` });

          return yield* decodeCheckpoint(yield* attempt(() => object.text())).pipe(
            Effect.mapError((cause) => new CheckpointStoreError({ cause })),
          );
        }),
      );
    }),
  };
};

/** Write-once, in memory. */
export const CheckpointStoreTest: Layer.Layer<CheckpointStore> = Layer.effect(
  CheckpointStore,
  Effect.gen(function* () {
    const stored = yield* Ref.make(new Map<string, Checkpoint>());

    return {
      put: (checkpoint) =>
        Effect.flatMap(Ref.get(stored), (map) =>
          map.has(checkpointKey(checkpoint))
            ? JSON.stringify(map.get(checkpointKey(checkpoint))) === JSON.stringify(checkpoint)
              ? Effect.void
              : Effect.fail(new CheckpointStoreError({ cause: "Checkpoint content conflicts" }))
            : Ref.set(stored, new Map(map).set(checkpointKey(checkpoint), checkpoint)),
        ),
      list: Effect.map(Ref.get(stored), (map) => [...map.values()]),
    };
  }),
);
