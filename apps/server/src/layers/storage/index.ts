import type { StorageDependencies } from "./dependencies.ts";
import { makeAnomaliesLayer } from "./anomalies.ts";
import { makeMaintenanceLayer } from "./maintenance.ts";
import { makeMultipartLayer } from "./multipart.ts";
import { makeProjectsLayer } from "./projects.ts";
import { makeIncidentLayer, makePurgeInventoryLayer } from "./purge.ts";
import { makeQuotaEvictionLayer, makeQuotasLayer } from "./quotas.ts";
import { makeRetentionRulesLayer } from "./retention.ts";

/** Artifact storage domains: retention, maintenance, anomalies, quotas, purges, multipart uploads and projects. */
export const makeStorageLayers = (dependencies: StorageDependencies) => {
  const retentionRulesLayer = makeRetentionRulesLayer(dependencies);
  const maintenanceLayer = makeMaintenanceLayer(dependencies, retentionRulesLayer);
  const anomaliesLayer = makeAnomaliesLayer(dependencies);
  const quotasLayer = makeQuotasLayer(dependencies);
  const purgeInventoryLayer = makePurgeInventoryLayer(dependencies);
  const quotaEvictionLayer = makeQuotaEvictionLayer(dependencies, quotasLayer, purgeInventoryLayer);
  const incidentLayer = makeIncidentLayer(dependencies, purgeInventoryLayer);
  const multipartLayer = makeMultipartLayer(dependencies);
  const projectsLayer = makeProjectsLayer(dependencies);

  return {
    retentionRulesLayer,
    maintenanceLayer,
    anomaliesLayer,
    quotasLayer,
    purgeInventoryLayer,
    quotaEvictionLayer,
    incidentLayer,
    multipartLayer,
    projectsLayer,
  };
};

export type StorageLayers = ReturnType<typeof makeStorageLayers>;
