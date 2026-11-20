import { Api, type CapabilityReport, type HealthReport, type SelfTestReport } from "@repo/api-spec";
import type * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { ContractError } from "../api-errors.ts";

/** A handler's result, or a response for what the contract cannot encode: a status or header. */
export type InstanceHandler<A, R> = Effect.Effect<
  A | HttpServerResponse.HttpServerResponse,
  ContractError,
  R
>;

/**
 * The instance API. Health answers 503 with its report when unhealthy; each
 * endpoint applies its own rate limit and authentication before anything else.
 */
export const instanceGroup = <HR, CR, SR>(handlers: {
  readonly health: InstanceHandler<typeof HealthReport.Type, HR>;
  readonly capabilities: InstanceHandler<typeof CapabilityReport.Type, CR>;
  readonly selftest: InstanceHandler<typeof SelfTestReport.Type, SR>;
}) =>
  HttpApiBuilder.group(Api, "instance", (group) =>
    group
      .handle("health", () => handlers.health)
      .handle("capabilities", () => handlers.capabilities)
      .handle("selftest", () => handlers.selftest),
  );
