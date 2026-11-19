import {
  AlertsLive,
  NotificationSink,
  MailerError,
  EmailSend,
  MailerLive,
  MailerDisabled,
  MailerConsole,
} from "@repo/mailer";
import * as Effect from "effect/Effect";
import { Database as DatabaseService, schema } from "@repo/db";
import * as Layer from "effect/Layer";
import type { WorkerBindings } from "../runtime/bindings.ts";
import type { PlatformLayers } from "./platform.ts";

/** The bindings and layers this module builds on. */
type Dependencies = Pick<
  WorkerBindings & PlatformLayers,
  "email" | "env" | "databaseLayer" | "capabilities"
>;

/** Email delivery and persisted user notifications. */
export const makeNotificationLayers = ({
  email,
  env,
  databaseLayer,
  capabilities,
}: Dependencies) => {
  const mailerLayer =
    capabilities.workersPlan === "local"
      ? MailerConsole
      : capabilities.emailSending.enabled && env.EMAIL_FROM
        ? MailerLive.pipe(
            Layer.provide(
              Layer.effect(
                EmailSend,
                Effect.gen(function* () {
                  const binding = yield* email.raw;

                  return {
                    from: env.EMAIL_FROM ?? "",
                    send: (message) => Effect.tryPromise(() => binding.send(message)),
                  };
                }),
              ),
            ),
          )
        : MailerDisabled;

  const notificationsLayer = AlertsLive.pipe(
    Layer.provide(mailerLayer),
    Layer.provide(
      Layer.effect(
        NotificationSink,
        Effect.gen(function* () {
          const database = yield* DatabaseService;

          return {
            persist: (alert: import("@repo/mailer").Alert) =>
              database
                .query("Notifications.persist", (db) =>
                  db
                    .insert(schema.notification)
                    .values({
                      id: alert.id,
                      userId: alert.userId,
                      kind: alert.kind,
                      detail: alert.detail,
                      createdAt: Date.now(),
                    })
                    .onConflictDoNothing(),
                )
                .pipe(
                  Effect.asVoid,
                  Effect.mapError((cause) => new MailerError({ cause })),
                ),
          };
        }),
      ),
    ),
    Layer.provide(databaseLayer),
  );

  return {
    mailerLayer,
    notificationsLayer,
  };
};

export type NotificationLayers = ReturnType<typeof makeNotificationLayers>;
