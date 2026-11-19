import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ArtifactStoreLive, R2Bucket, type ArtifactBucket } from "@repo/artifacts/cache";

/** `ArtifactStore` over the injected bucket, run with the caller's services. */
export const makeStoreLayer = <R>(bucket: ArtifactBucket<R>) =>
  ArtifactStoreLive.pipe(
    Layer.provide(
      Layer.effect(
        R2Bucket,
        Effect.gen(function* () {
          const context = yield* Effect.context<R>();

          return {
            invalidateUpload: bucket.invalidateUpload
              ? (key, session) =>
                  bucket.invalidateUpload!(key, session).pipe(Effect.provideContext(context))
              : undefined,
            head: (key) => bucket.head(key).pipe(Effect.provideContext(context)),
            get: (key) => bucket.get(key).pipe(Effect.provideContext(context)),
            put: (key, body, options) =>
              bucket.put(key, body, options).pipe(Effect.provideContext(context)),
            delete: (keys) => bucket.delete(keys).pipe(Effect.provideContext(context)),
          };
        }),
      ),
    ),
  );
