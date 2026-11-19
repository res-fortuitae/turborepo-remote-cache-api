import * as Cloudflare from "@alchemy.run/cloudflare";
import { AnalyticsRollups, StorageReconciliation } from "@repo/analytics";
import { Anomalies, IncidentPurge, QuotaEviction } from "@repo/artifacts";
import { dailyAuditJob, drainOutboxJob } from "@repo/audit";
import { apiKeyDigestJob, reconcileAuthAuditJob } from "@repo/auth";
import { ReplayGuardLive } from "@repo/db";
import { pruneOidcReplayIds } from "@repo/oidc";
import { ProjectMaintenance } from "@repo/projects";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ServerLayers } from "../layers/index.ts";

/** Cron failures are swallowed by the event source, so log them here. */
const job = <A, E, R>(schedule: string, effect: Effect.Effect<A, E, R>) =>
  Cloudflare.Workers.cron(schedule, () => effect.pipe(Effect.tapCause(Effect.logError)));

/** Every scheduled job the Worker runs, with its cron schedule. */
export const registerJobs = (layers: ServerLayers) =>
  Effect.gen(function* () {
    const {
      analyticsRollupsLayer,
      reconciliationLayer,
      auditStreamEnabled,
      auditJobsLayer,
      databaseLayer,
      authConfig,
      notificationsLayer,
      originLayer,
      authLayer,
      auditLayer,
      maintenanceLayer,
      anomaliesLayer,
      quotaEvictionLayer,
      incidentLayer,
    } = layers;

    if (analyticsRollupsLayer) {
      yield* job(
        "5 * * * *",
        AnalyticsRollups.use((rollups) => rollups.hourly).pipe(
          Effect.provide(analyticsRollupsLayer),
        ),
      );
      yield* job(
        "15 2 * * *",
        AnalyticsRollups.use((rollups) => rollups.daily).pipe(
          Effect.provide(analyticsRollupsLayer),
        ),
      );
    }

    yield* job(
      "* * * * *",
      StorageReconciliation.use((reconciliation) => reconciliation.tick).pipe(
        Effect.provide(reconciliationLayer),
      ),
    );

    yield* job(
      "* * * * *",
      auditStreamEnabled ? drainOutboxJob.pipe(Effect.provide(auditJobsLayer)) : Effect.void,
    );
    yield* job("17 3 * * *", dailyAuditJob.pipe(Effect.provide(auditJobsLayer)));
    yield* job(
      "13 * * * *",
      pruneOidcReplayIds.pipe(Effect.provide(ReplayGuardLive.pipe(Layer.provide(databaseLayer)))),
    );

    yield* job(
      "43 4 * * *",
      apiKeyDigestJob.pipe(
        Effect.provide(Layer.mergeAll(databaseLayer, authConfig, notificationsLayer)),
        Effect.provide(originLayer),
      ),
    );
    yield* job(
      "*/5 * * * *",
      reconcileAuthAuditJob.pipe(
        Effect.provide(
          Layer.mergeAll(authLayer, auditLayer.pipe(Layer.provide(databaseLayer)), databaseLayer),
        ),
        Effect.provide(originLayer),
      ),
    );

    yield* job(
      "*/2 * * * *",
      ProjectMaintenance.use((maintenance) => maintenance.tick).pipe(
        Effect.provide(maintenanceLayer),
      ),
    );
    yield* job(
      "* * * * *",
      Anomalies.use((anomalies) => anomalies.tick).pipe(Effect.provide(anomaliesLayer)),
    );
    yield* job(
      "* * * * *",
      QuotaEviction.use((eviction) => eviction.tick).pipe(Effect.provide(quotaEvictionLayer)),
    );
    yield* job(
      "* * * * *",
      IncidentPurge.use((purge) => purge.tick).pipe(Effect.provide(incidentLayer)),
    );
  });
