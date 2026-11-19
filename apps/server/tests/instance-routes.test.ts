/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing. */
import { expect, test } from "bun:test";
import { InstanceApi } from "@repo/api-spec";
import { Effect } from "effect";
import { HttpApi } from "effect/http-api";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { instanceGroup } from "../src/http/instance/instance.ts";
import { apiClient } from "./support/http-api.ts";

const reply = (name: string, status = 200) => HttpServerResponse.json({ name }, { status });

const send = (request: Request) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* apiClient(
        HttpApi.make("RemoteCache").add(InstanceApi),
        instanceGroup({
          health: reply("health", 503),
          capabilities: reply("capabilities"),
          selftest: reply("selftest"),
        }),
      );

      return yield* client(request);
    }),
  );

test("instance endpoints reach their handlers, which keep their own statuses", async () => {
  const health = await send(new Request("https://cache.example/healthz"));
  const capabilities = await send(new Request("https://cache.example/api/instance/capabilities"));
  const selftest = await send(
    new Request("https://cache.example/api/instance/selftest", { method: "POST" }),
  );

  expect(health.status).toBe(503);
  expect(await health.json()).toEqual({ name: "health" });
  expect(await capabilities.json()).toEqual({ name: "capabilities" });
  expect(await selftest.json()).toEqual({ name: "selftest" });
});

test("instance endpoints reject other methods with the allowed one", async () => {
  const health = await send(new Request("https://cache.example/healthz", { method: "POST" }));
  const selftest = await send(new Request("https://cache.example/api/instance/selftest"));

  expect(health.status).toBe(405);
  expect(health.headers.get("allow")).toBe("GET");
  expect(selftest.status).toBe(405);
  expect(selftest.headers.get("allow")).toBe("POST");
});
