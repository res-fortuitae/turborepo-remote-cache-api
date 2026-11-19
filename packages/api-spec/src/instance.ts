import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ApiAuthorization } from "./authorization.ts";
import { CapabilityReport } from "./capabilities.ts";
import { HealthReport, SelfTestReport } from "./health.ts";
import { ApiErrors } from "./http-errors.ts";

/** Instance operations: health probes, the capability report and the admin self-test. */
export const InstanceApi = HttpApiGroup.make("instance")
  .add(
    /** Public; answers 503 with the same report when a dependency is unhealthy. */
    HttpApiEndpoint.get("health", "/healthz", { success: HealthReport, error: ApiErrors }),
    /** For signed-in users, or bearer clients when the legacy token is enabled. */
    HttpApiEndpoint.get("capabilities", "/api/instance/capabilities", {
      success: CapabilityReport,
      error: ApiErrors,
    }),
    /** Instance administrators only; exercises the cache flow in an isolated namespace. */
    HttpApiEndpoint.post("selftest", "/api/instance/selftest", {
      success: SelfTestReport,
      error: ApiErrors,
    }),
  )
  .middleware(ApiAuthorization);
