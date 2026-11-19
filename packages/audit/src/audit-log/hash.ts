import { AuditEvent } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** JSON with object keys sorted at every level, so equal events hash equally. */
export const canonicalJson = (event: Partial<AuditEvent>): string =>
  JSON.stringify(event, (_key, nested: Schema.Json) =>
    Predicate.isObject(nested) && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : nested,
  );

/** `SHA-256(prevHash || canonicalJson(event))`, over the event without its own `hash`. */
export const hashEvent = (event: Omit<AuditEvent, "hash">) =>
  Effect.promise(() =>
    crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode((event.prevHash ?? "") + canonicalJson(event)),
    ),
  ).pipe(Effect.map(toHex));

export const decodeEvent = Schema.decodeUnknownEffect(AuditEvent);
