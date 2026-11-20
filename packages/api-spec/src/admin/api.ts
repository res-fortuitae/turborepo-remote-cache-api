import * as Schema from "effect/Schema";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { Id, PaginationParams } from "../common.ts";
import { ApiErrors } from "../http-errors.ts";
import { ApiAuthorization } from "../authorization.ts";
import { GrantRequest, ProjectAccessDirectory, ProjectGrant, ProjectGrants } from "./grants.ts";
import {
  CreateProjectRequest,
  DeleteProjectRequest,
  Project,
  ProjectList,
  ProjectStorage,
  UpdateProjectRequest,
} from "./projects.ts";
import {
  TestTrustPoliciesRequest,
  TestTrustPoliciesResponse,
  TrustPolicy,
  TrustPolicyList,
  TrustPolicyRequest,
} from "./trust-policies.ts";

export const OrgParams = Schema.Struct({ id: Id });
export const ProjectParams = Schema.Struct({ id: Id });

export const GrantParams = Schema.Struct({
  id: Id,
  principalType: GrantRequest.fields.principalType,
  principalId: Id,
});

export const TrustPolicyParams = Schema.Struct({ id: Id, policyId: Id });

export const AdminApi = HttpApiGroup.make("admin")
  .add(
    HttpApiEndpoint.get("listProjects", "/orgs/:id/projects", {
      params: OrgParams,
      query: PaginationParams,
      success: ProjectList,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("createProject", "/orgs/:id/projects", {
      params: OrgParams,
      payload: CreateProjectRequest,
      success: Project.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("getProject", "/projects/:id", {
      params: ProjectParams,
      success: Project,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("getProjectStorage", "/projects/:id/storage", {
      params: ProjectParams,
      success: ProjectStorage,
      error: ApiErrors,
    }),
    HttpApiEndpoint.patch("updateProject", "/projects/:id", {
      params: ProjectParams,
      payload: UpdateProjectRequest,
      success: Project,
      error: ApiErrors,
    }),
    HttpApiEndpoint.delete("deleteProject", "/projects/:id", {
      params: ProjectParams,
      payload: DeleteProjectRequest,
      success: HttpApiSchema.Accepted,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("getAccessDirectory", "/projects/:id/access-directory", {
      params: ProjectParams,
      success: ProjectAccessDirectory,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("listGrants", "/projects/:id/grants", {
      params: ProjectParams,
      success: ProjectGrants,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("addGrant", "/projects/:id/grants", {
      params: ProjectParams,
      payload: GrantRequest,
      success: ProjectGrant.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.delete("removeGrant", "/projects/:id/grants/:principalType/:principalId", {
      params: GrantParams,
      success: HttpApiSchema.NoContent,
      error: ApiErrors,
    }),
    HttpApiEndpoint.get("listTrustPolicies", "/projects/:id/trust-policies", {
      params: ProjectParams,
      success: TrustPolicyList,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("testTrustPolicies", "/projects/:id/trust-policies/test", {
      params: ProjectParams,
      payload: TestTrustPoliciesRequest,
      success: TestTrustPoliciesResponse,
      error: ApiErrors,
    }),
    HttpApiEndpoint.post("createTrustPolicy", "/projects/:id/trust-policies", {
      params: ProjectParams,
      payload: TrustPolicyRequest,
      success: TrustPolicy.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.put("updateTrustPolicy", "/projects/:id/trust-policies/:policyId", {
      params: TrustPolicyParams,
      payload: TrustPolicyRequest,
      success: TrustPolicy,
      error: ApiErrors,
    }),
    HttpApiEndpoint.delete("deleteTrustPolicy", "/projects/:id/trust-policies/:policyId", {
      params: TrustPolicyParams,
      success: HttpApiSchema.NoContent,
      error: ApiErrors,
    }),
  )
  .middleware(ApiAuthorization);
