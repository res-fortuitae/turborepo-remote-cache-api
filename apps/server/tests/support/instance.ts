import {
  type CapabilityReport,
  type HealthReport,
  InstanceApi,
  type SelfTestReport,
} from "@repo/api-spec";
import { Effect } from "effect";
import { HttpApi } from "effect/http-api";
import { instanceGroup, type InstanceHandler } from "../../src/http/instance/instance.ts";
import { apiClient } from "./http-api.ts";

const notUnderTest = Effect.die("This instance endpoint is not under test");

/** Serve the instance group as the Worker does; endpoints left out die if called. */
export const instanceClient = <HR = never, CR = never, SR = never>(handlers: {
  readonly health?: InstanceHandler<typeof HealthReport.Type, HR>;
  readonly capabilities?: InstanceHandler<typeof CapabilityReport.Type, CR>;
  readonly selftest?: InstanceHandler<typeof SelfTestReport.Type, SR>;
}) =>
  apiClient(
    HttpApi.make("RemoteCache").add(InstanceApi),
    instanceGroup({
      health: handlers.health ?? notUnderTest,
      capabilities: handlers.capabilities ?? notUnderTest,
      selftest: handlers.selftest ?? notUnderTest,
    }),
  );
