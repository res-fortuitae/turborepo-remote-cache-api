import { Context, type Effect, Schema } from "effect";

export class AnomalyDeliveryError extends Schema.TaggedError<AnomalyDeliveryError>()(
  "AnomalyDeliveryError",
  {},
) {}
export class AnomalyAlerts extends Context.Service<
  AnomalyAlerts,
  {
    readonly notify: (alert: {
      readonly id: string;
      readonly userId: string;
      readonly to: string;
      readonly kind: "anomaly";
      readonly detail: string;
      readonly consoleURL: string;
    }) => Effect.Effect<void, AnomalyDeliveryError>;
  }
>()("@repo/artifacts/AnomalyAlerts") {}
