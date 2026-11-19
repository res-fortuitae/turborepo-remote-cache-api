import { isAPIError } from "better-auth/api";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { BetterAuthSecondaryStorage } from "../options.ts";
import type { SecondaryStorageService } from "../secondary-storage.ts";
import { AuthError } from "./service.ts";

export const callBetterAuth = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isAPIError(cause)
        ? new AuthError({ operation, status: cause.statusCode, message: cause.message, cause })
        : new AuthError({ operation, status: 500, message: "Better Auth failed", cause }),
  });

/** KV can't get-and-delete or increment atomically; the options never route these to it. */
const unsupported = (operation: string) => () =>
  Promise.reject(
    new Error(`SecondaryStorage.${operation} needs atomicity that KV lacks (ADR 0002)`),
  );

export const toBetterAuthStorage = (
  storage: SecondaryStorageService,
): BetterAuthSecondaryStorage => ({
  get: (key) => Effect.runPromise(Effect.map(storage.get(key), Option.getOrNull)),
  set: (key, value, ttl) => Effect.runPromise(storage.set(key, value, ttl)),
  delete: (key) => Effect.runPromise(storage.delete(key)),
  getAndDelete: unsupported("getAndDelete"),
  increment: unsupported("increment"),
});
