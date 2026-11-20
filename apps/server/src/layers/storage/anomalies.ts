import { Alerts } from "@repo/mailer";
import { AnomaliesLive, AnomalyAlerts, AnomalyDeliveryError } from "@repo/artifacts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { StorageDependencies } from "./dependencies.ts";

/** Usage anomaly detection, alerting through the notification layer. */
export const makeAnomaliesLayer = ({
  originLayer,
  databaseLayer,
  coordinatorLayer,
  auditLayer,
  notificationsLayer,
}: Pick<
  StorageDependencies,
  "originLayer" | "databaseLayer" | "coordinatorLayer" | "auditLayer" | "notificationsLayer"
>) =>
  AnomaliesLive.pipe(
    Layer.provide(originLayer),
    Layer.provide(
      Layer.mergeAll(
        auditLayer,
        coordinatorLayer,
        Layer.effect(
          AnomalyAlerts,
          Effect.map(Alerts, (alerts) => ({
            notify: (alert) =>
              alerts.notify(alert).pipe(Effect.mapError(() => new AnomalyDeliveryError({}))),
          })),
        ).pipe(Layer.provide(notificationsLayer)),
      ),
    ),
    Layer.provide(databaseLayer),
  );
