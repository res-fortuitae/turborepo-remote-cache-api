/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { instanceClient } from "./support/instance.ts";

const health = {
  version: "0.1.0",
  schema_version: 1,
  healthy: false,
  checks: { d1: "ok", r2: "error", kv: "ok", coordinator: "ok" },
  capabilities: {
    analytics: false,
    auditHistory: false,
    directUploads: false,
    emailSending: false,
  },
} as const;

const selftest = {
  ok: true,
  requestId: "r",
  auth: { github: false, orgCreation: "admins" },
  steps: [],
};

const send = (request: Request) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* instanceClient({
        health: Effect.succeed(HttpServerResponse.jsonUnsafe(health, { status: 503 })),
        capabilities: Effect.die("capabilities are not under test"),
        selftest: Effect.succeed(selftest),
      });

      return yield* client(request);
    }),
  );

test("instance endpoints reach their handlers, which keep their own statuses", async () => {
  const unhealthy = await send(new Request("https://cache.example/healthz"));
  const report = await send(
    new Request("https://cache.example/api/instance/selftest", { method: "POST" }),
  );

  expect(unhealthy.status).toBe(503);
  expect(unhealthy.headers.get("cache-control")).toBe("no-store");
  expect(await unhealthy.json()).toEqual(health);
  expect(report.status).toBe(200);
  expect(await report.json()).toEqual(selftest);
});

test("instance endpoints reject other methods with the allowed one", async () => {
  const health = await send(new Request("https://cache.example/healthz", { method: "POST" }));
  const selftest = await send(new Request("https://cache.example/api/instance/selftest"));

  expect(health.status).toBe(405);
  expect(health.headers.get("allow")).toBe("GET");
  expect(selftest.status).toBe(405);
  expect(selftest.headers.get("allow")).toBe("POST");
});
