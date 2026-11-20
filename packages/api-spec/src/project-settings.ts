import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import {
  ArtifactSigningRequest,
  ArtifactSigningStatus,
  QuotaReport,
  QuotaSettings,
} from "./admin/index.ts";
import { AnomalyReport, AnomalySettingsRequest } from "./anomalies.ts";
import { ApiAuthorization } from "./authorization.ts";
import { Id } from "./common.ts";
import { ApiErrors } from "./http-errors.ts";
import { PurgeFilter, PurgeJobReport } from "./purge.ts";

const ProjectParams = { id: Id };
const PurgeParams = { id: Id, jobId: Id };
const AcceptedPurge = PurgeJobReport.pipe(HttpApiSchema.status(202));

/**
 * Administrator settings for projects and orgs: storage quotas, anomaly
 * containment, artifact signing and incident purges. Every change needs a
 * fresh session from the dashboard's origin and, by policy, a passkey proof.
 */
export const ProjectSettingsApi = HttpApiGroup.make("projectSettings")
  .add(
    HttpApiEndpoint.get("projectQuotas", "/projects/:id/quotas", {
      params: ProjectParams,
      success: QuotaReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("configureProjectQuotas", "/projects/:id/quotas", {
      params: ProjectParams,
      payload: QuotaSettings,
      success: QuotaReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("orgQuotas", "/orgs/:id/quotas", {
      params: ProjectParams,
      success: QuotaReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("configureOrgQuotas", "/orgs/:id/quotas", {
      params: ProjectParams,
      payload: QuotaSettings,
      success: QuotaReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("anomalySettings", "/projects/:id/anomalies", {
      params: ProjectParams,
      success: AnomalyReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("updateAnomalySettings", "/projects/:id/anomalies", {
      params: ProjectParams,
      payload: AnomalySettingsRequest,
      success: AnomalyReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("artifactSigning", "/projects/:id/signing", {
      params: ProjectParams,
      success: ArtifactSigningStatus,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("updateArtifactSigning", "/projects/:id/signing", {
      params: ProjectParams,
      payload: ArtifactSigningRequest,
      success: ArtifactSigningStatus,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("rotateArtifactSigning", "/projects/:id/signing/rotate", {
      params: ProjectParams,
      success: ArtifactSigningStatus,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("startPurge", "/projects/:id/purges", {
      params: ProjectParams,
      payload: PurgeFilter,
      success: AcceptedPurge,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("purge", "/projects/:id/purges/:jobId", {
      params: PurgeParams,
      success: PurgeJobReport,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("confirmPurge", "/projects/:id/purges/:jobId/confirm", {
      params: PurgeParams,
      success: AcceptedPurge,
      error: ApiErrors,
    }),
  )
  .middleware(ApiAuthorization);
