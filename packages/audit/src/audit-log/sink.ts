import type { AuditEvent } from "@repo/api-spec";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

export class AuditSinkError extends Schema.TaggedError<AuditSinkError>()("AuditSinkError", {
  cause: Schema.Unknown,
}) {}

/**
 * The append-only stream events are exported to (Basin Pipelines, STV-459).
 * Delivery is at least once: consumers remove duplicates by `id`.
 */
export interface AuditSinkService {
  readonly send: (events: readonly AuditEvent[]) => Effect.Effect<void, AuditSinkError>;
}

export class AuditSink extends Context.Service<AuditSink, AuditSinkService>()(
  "@repo/audit/AuditSink",
) {}

/** An `AuditSink` over a stream producer, such as the Basin Pipelines `audit` stream binding. */
export const makeAuditSink = (
  send: (events: readonly AuditEvent[]) => Effect.Effect<void, unknown>,
): Layer.Layer<AuditSink> =>
  Layer.succeed(AuditSink, {
    send: (events) => send(events).pipe(Effect.mapError((cause) => new AuditSinkError({ cause }))),
  });

/** Fails every send. For hosts with no stream yet: rows wait in the outbox. */
export const AuditSinkUnconfigured: Layer.Layer<AuditSink> = Layer.succeed(AuditSink, {
  send: () => Effect.fail(new AuditSinkError({ cause: "No audit stream is configured" })),
});

/** Keeps sent events in memory, in order. */
export class AuditSinkMemory extends Context.Service<
  AuditSinkMemory,
  { readonly events: Effect.Effect<readonly AuditEvent[]> }
>()("@repo/audit/AuditSinkMemory") {}

export const AuditSinkTest: Layer.Layer<AuditSink | AuditSinkMemory> = Layer.effectContext(
  Effect.gen(function* () {
    const sent = yield* Ref.make<readonly AuditEvent[]>([]);

    return Context.make(AuditSink, {
      send: (events) => Ref.update(sent, (previous) => [...previous, ...events]),
    }).pipe(Context.add(AuditSinkMemory, { events: Ref.get(sent) }));
  }),
);
