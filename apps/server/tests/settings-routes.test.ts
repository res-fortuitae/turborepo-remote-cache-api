/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing. */
import { expect, test } from "bun:test";
import { ProjectSettingsApi } from "@repo/api-spec";
import { Effect } from "effect";
import { HttpApi } from "effect/http-api";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { projectSettingsGroup } from "../src/http/admin/settings.ts";
import { apiClient } from "./support/http-api.ts";

const reply = (area: string) => HttpServerResponse.json({ area });

const send = (method: string, path: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* apiClient(
        HttpApi.make("RemoteCache").add(ProjectSettingsApi),
        projectSettingsGroup({
          quotas: reply("quotas"),
          anomalies: reply("anomalies"),
          signing: reply("signing"),
          purges: reply("purges"),
        }),
      );

      return yield* client(new Request(`https://cache.example${path}`, { method }));
    }),
  );

test("each settings path reaches its area's handler", async () => {
  for (const [method, path, area] of [
    ["GET", "/projects/p/quotas", "quotas"],
    ["POST", "/projects/p/quotas", "quotas"],
    ["GET", "/orgs/o/quotas", "quotas"],
    ["POST", "/orgs/o/quotas", "quotas"],
    ["GET", "/projects/p/anomalies", "anomalies"],
    ["POST", "/projects/p/anomalies", "anomalies"],
    ["GET", "/projects/p/signing", "signing"],
    ["POST", "/projects/p/signing", "signing"],
    ["POST", "/projects/p/signing/rotate", "signing"],
    ["POST", "/projects/p/purges", "purges"],
    ["GET", "/projects/p/purges/job-1", "purges"],
    ["POST", "/projects/p/purges/job-1/confirm", "purges"],
  ] as const) {
    const response = await send(method, path);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ area });
  }
});

test("settings paths reject other methods", async () => {
  const response = await send("DELETE", "/projects/p/quotas");

  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("GET, POST");
});
