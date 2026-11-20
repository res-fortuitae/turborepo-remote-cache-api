import * as Effect from "effect/Effect";
import { acquireWorkerBindings } from "../runtime/bindings.ts";
import { makeAnalyticsLayers } from "./analytics.ts";
import { makeAuditLayers } from "./audit.ts";
import { makeIdentityLayers } from "./identity.ts";
import { makeNotificationLayers } from "./notifications.ts";
import { makePlatformLayers } from "./platform.ts";
import { makeStorageLayers } from "./storage/index.ts";
import { makeTokenLayers } from "./tokens.ts";

/**
 * Compose every domain layer the Worker serves, in dependency order.
 *
 * Each step only builds layer values; nothing runs until a request or cron
 * provides them. Bindings that resolve per request (D1, KV, R2) stay deferred.
 */
export const makeServerLayers = Effect.gen(function* () {
  const bindings = yield* acquireWorkerBindings;
  const platform = yield* makePlatformLayers(bindings);
  const audit = makeAuditLayers({ ...bindings, ...platform });
  const notifications = makeNotificationLayers({ ...bindings, ...platform });
  const analytics = makeAnalyticsLayers({ ...bindings, ...platform });
  const identity = makeIdentityLayers({ ...bindings, ...platform, ...audit, ...notifications });
  const storage = makeStorageLayers({
    ...bindings,
    ...platform,
    ...audit,
    ...notifications,
    ...analytics,
    ...identity,
  });
  const tokens = makeTokenLayers({ ...bindings, ...platform, ...audit, ...identity, ...storage });

  return {
    ...bindings,
    ...platform,
    ...audit,
    ...notifications,
    ...analytics,
    ...identity,
    ...storage,
    ...tokens,
  };
});

export type ServerLayers = Effect.Success<typeof makeServerLayers>;
