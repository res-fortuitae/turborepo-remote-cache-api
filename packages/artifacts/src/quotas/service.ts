import { Database, schema } from "@repo/db";
import { AuditLog, type AuditInput } from "@repo/audit";
import { Context, Effect, Layer } from "effect";
import { createQuotaConfig } from "./config.ts";
import { QuotaUnavailable } from "./errors.ts";
import { createQuotaLedger } from "./ledger.ts";
import { QuotaDefaults, type QuotaScope, type QuotaSettings } from "./model.ts";
import { createQuotaNotify } from "./notify.ts";
import { createQuotaReserve } from "./reserve.ts";
import { createQuotaSchedule, createQuotaStatus } from "./status.ts";

const make = Effect.gen(function* () {
  const db = yield* Database,
    defaults = yield* QuotaDefaults,
    audit = yield* AuditLog;
  const config = createQuotaConfig(db, defaults);
  const status = createQuotaStatus(db, config);
  const schedule = createQuotaSchedule(db, config);
  return {
    config: (scope: QuotaScope) =>
      config(scope).pipe(Effect.mapError(() => new QuotaUnavailable())),
    status: (scope: QuotaScope) =>
      status(scope).pipe(Effect.mapError(() => new QuotaUnavailable())),
    configure: (scope: QuotaScope, settings: QuotaSettings, event: AuditInput) =>
      audit
        .commit({ ...event, action: "quota.configure", metadata: { ...settings } }, (q) => [
          q
            .insert(schema.quotaConfig)
            .values({ ...scope, ...settings })
            .onConflictDoUpdate({
              target: [schema.quotaConfig.orgId, schema.quotaConfig.projectId],
              set: settings,
            }),
        ])
        .pipe(
          Effect.asVoid,
          Effect.mapError(() => new QuotaUnavailable()),
        ),
    reserve: createQuotaReserve(db, config, status, schedule),
    ...createQuotaLedger(db),
    notify: createQuotaNotify(db, status),
  };
});
export class Quotas extends Context.Service<Quotas, Effect.Success<typeof make>>()(
  "@repo/artifacts/Quotas",
) {}
export const QuotasLive = Layer.effect(Quotas, make);
