export * from "./common.ts";

export * from "./errors.ts";

export * from "./authorization.ts";

export * from "./cache.ts";

export * from "./oidc.ts";

export * from "./admin/index.ts";

export * from "./analytics.ts";

export * from "./audit.ts";

import { HttpApi } from "effect/http-api";
import { CacheApi } from "./cache.ts";
import { DeveloperTokenApi, OidcApi } from "./oidc.ts";
import { AdminApi } from "./admin/index.ts";
import { AnalyticsApi } from "./analytics.ts";
import { AuditApi } from "./audit.ts";
import { InstanceApi } from "./instance.ts";
import { ProjectSettingsApi } from "./project-settings.ts";

export const Api = HttpApi.make("RemoteCache").add(
  CacheApi,
  OidcApi,
  DeveloperTokenApi,
  AdminApi,
  AnalyticsApi,
  AuditApi,
  InstanceApi,
  ProjectSettingsApi,
);

export * from "./capabilities.ts";

export { InstanceApi } from "./instance.ts";
export { ProjectSettingsApi } from "./project-settings.ts";

export { PurgeFilter, PurgeJobReport, PurgeReport } from "./purge.ts";
export { AnomalyIncident, AnomalyReport, AnomalySettingsRequest } from "./anomalies.ts";
export {
  MULTIPART_PART_BYTES,
  MAX_MULTIPART_PARTS,
  MAX_EDGE_ARTIFACT_BYTES,
  MultipartCreate,
  MultipartComplete,
  MultipartCreated,
  UploadedPart,
} from "./uploads.ts";

export { DeveloperTokenRequest, DeveloperTokenApi, MAX_CACHE_TOKEN_TTL_SECONDS } from "./oidc.ts";
export { HealthReport, SelfTestReport } from "./health.ts";
export { CacheEventRecord, ArtifactOperationRecord } from "./analytics-events.ts";
export {
  builtInOrganizationRoles,
  organizationPermissionCatalog,
  type OrganizationPermissions,
  type OrganizationResource,
} from "./org-permissions.ts";
