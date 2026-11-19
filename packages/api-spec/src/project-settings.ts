import * as Schema from "effect/Schema";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ArtifactSigningStatus } from "./admin.ts";
import { ApiAuthorization } from "./authorization.ts";
import { Id } from "./common.ts";
import { ApiErrors } from "./http-errors.ts";

const ProjectParams = { id: Id };
const PurgeParams = { id: Id, jobId: Id };

/**
 * Administrator settings for projects and orgs: storage quotas, anomaly
 * containment, artifact signing and incident purges. Every change needs a
 * fresh session from the dashboard's origin and, by policy, a passkey proof.
 */
export const ProjectSettingsApi = HttpApiGroup.make("projectSettings")
  .add(
    HttpApiEndpoint.get("projectQuotas", "/projects/:id/quotas", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("configureProjectQuotas", "/projects/:id/quotas", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("orgQuotas", "/orgs/:id/quotas", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("configureOrgQuotas", "/orgs/:id/quotas", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("anomalySettings", "/projects/:id/anomalies", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("updateAnomalySettings", "/projects/:id/anomalies", {
      params: ProjectParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("artifactSigning", "/projects/:id/signing", {
      params: ProjectParams,
      success: ArtifactSigningStatus,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("updateArtifactSigning", "/projects/:id/signing", {
      params: ProjectParams,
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
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("purge", "/projects/:id/purges/:jobId", {
      params: PurgeParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("confirmPurge", "/projects/:id/purges/:jobId/confirm", {
      params: PurgeParams,
      success: Schema.Json,
      error: ApiErrors,
    }),
  )
  .middleware(ApiAuthorization);
