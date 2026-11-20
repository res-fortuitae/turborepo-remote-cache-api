import * as Schema from "effect/Schema";

const AnomalyConfigFields = {
  enabled: Schema.Boolean,
  readOnlyOnAlert: Schema.Boolean,
  revokeOnAlert: Schema.Boolean,
  minHourlyWrites: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 1_000_000 })),
  volumeMultiplier: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 100 })),
  maxExchangeIPs: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 100 })),
};

/** New anomaly containment settings; `resume` lifts an active write fence. */
export const AnomalySettingsRequest = Schema.Struct({
  ...AnomalyConfigFields,
  resume: Schema.Boolean,
});

export const AnomalyIncident = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  projectId: Schema.String,
  code: Schema.String,
  detail: Schema.String,
  createdAt: Schema.Number,
  delivered: Schema.Boolean,
});

/** A project's anomaly settings, whether writes are fenced, and its latest incidents. */
export const AnomalyReport = Schema.Struct({
  config: Schema.Struct({
    projectId: Schema.String,
    enabled: Schema.Boolean,
    readOnlyOnAlert: Schema.Boolean,
    revokeOnAlert: Schema.Boolean,
    minHourlyWrites: Schema.Int,
    volumeMultiplier: Schema.Int,
    maxExchangeIPs: Schema.Int,
  }),
  blocked: Schema.Boolean,
  incidents: Schema.Array(AnomalyIncident),
});
