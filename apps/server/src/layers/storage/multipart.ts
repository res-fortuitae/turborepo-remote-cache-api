import { MultipartUploadsLive, MultipartBucket, MultipartSecret } from "@repo/artifacts";
import { makeMultipartBucket } from "../../runtime/multipart-bucket.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";

/** Multipart uploads straight to the artifact bucket, signed with the auth secret. */
export const makeMultipartLayer = ({
  bucket,
  authSecret,
}: Pick<StorageDependencies, "bucket" | "authSecret">) =>
  MultipartUploadsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.effect(MultipartSecret, authSecret),
        Layer.effect(MultipartBucket, Effect.map(bucket.raw, makeMultipartBucket)),
      ),
    ),
  );
