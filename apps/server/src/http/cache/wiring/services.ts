import type * as Effect from "effect/Effect";
import type { CanonicalOrigin } from "@repo/deploy-config";
import type { ServerLayers } from "../../../layers/index.ts";

/** The per-request services the cache API runs with: the Worker's bindings and its origin. */
export type CacheServices =
  | Effect.Services<ReturnType<ServerLayers["bucket"]["head"]>>
  | CanonicalOrigin;
