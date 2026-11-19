/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Exercises the HTTP adapter at the Bun/Effect boundary. */
import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Auth } from "@repo/auth";
import { Database, schema } from "@repo/db";
import { CanonicalOrigin } from "@repo/deploy-config";
import { DatabaseTest } from "@repo/db/testing";
import { AuthTest } from "@repo/auth/testing";
import { resolveCapabilities } from "@repo/infra";
import { CapabilityReport } from "@repo/shared";
import { AnalyticsEmitter } from "@repo/analytics";
import { RateLimiterTest } from "@repo/ratelimit";
import { Mailer } from "@repo/mailer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { capabilitiesRoute } from "../src/http/instance/capabilities.ts";
import { Capabilities, capabilityLayers } from "../src/config/capabilities.ts";
import { ApiError, artifactApi } from "../src/http/cache/artifact-api.ts";
import { createArtifactCache } from "../src/http/cache/edge-cache.ts";
import { memoryBucket } from "./support/in-process.ts";

const decodeCapabilities = Schema.decodeUnknownSync(CapabilityReport);

const report = resolveCapabilities(
  { dev: false, catalogToken: false, features: { analytics: false } },
  { workersPlan: "unknown", zonePlan: "none" },
);

const token = Redacted.make("capabilities-test-token");

const request = async (
  headers: Record<string, string> = {},
  method = "GET",
  legacyEnabled = true,
) => {
  const response = await Effect.runPromise(
    capabilitiesRoute(report, legacyEnabled ? token : undefined, AuthTest).pipe(
      Effect.provide(RateLimiterTest),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("http://localhost/api/instance/capabilities", { headers, method }),
        ),
      ),
      Effect.scoped,
    ),
  );

  return HttpServerResponse.toWeb(response);
};

test("doctor receives a versioned, non-cacheable capability report", async () => {
  const response = await request({ authorization: "Bearer capabilities-test-token" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(decodeCapabilities(await response.json())).toEqual(report);
});

test("capabilities reject anonymous, invalid credentials and mutations", async () => {
  expect((await request()).status).toBe(401);
  expect((await request({ authorization: "Bearer invalid" })).status).toBe(401);
  const mutation = await request({ authorization: "Bearer capabilities-test-token" }, "POST");
  expect(mutation.status).toBe(405);
  expect(mutation.headers.get("allow")).toBe("GET");
});

test("the configured instance token is rejected with legacy authentication disabled", async () => {
  const response = await request({ authorization: "Bearer capabilities-test-token" }, "GET", false);
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("signed-in sessions can read capabilities when legacy authentication is disabled", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Database;
      const now = yield* Clock.currentTimeMillis;
      const token = "session-token";
      yield* db.batch((db) => [
        db.insert(schema.user).values({
          id: "user",
          email: "user@example.com",
          name: "User",
          createdAt: new Date(now),
          updatedAt: new Date(now),
        }),
        db.insert(schema.session).values({
          id: "session",
          token,
          userId: "user",
          expiresAt: new Date(now + 60_000),
          createdAt: new Date(now),
          updatedAt: new Date(now),
        }),
      ]);
      const signature = createHmac("sha256", "auth-test-secret-0123456789abcdef0123456789")
        .update(token)
        .digest("base64");
      const response = yield* capabilitiesRoute(report, undefined, AuthTest).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("http://localhost/api/instance/capabilities", {
              headers: {
                cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
              },
            }),
          ),
        ),
      );

      expect(response.status).toBe(200);
    }).pipe(Effect.provide(Layer.merge(AuthTest, RateLimiterTest))),
  ));

test("capabilities return 429 before initializing session auth when the IP budget is spent", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const authLayer = Layer.effect(Auth, Effect.die("Session auth must be lazy"));
      const call = (headers: Record<string, string>) =>
        capabilitiesRoute(report, token, authLayer).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://localhost/api/instance/capabilities", {
                headers: {
                  "cf-connecting-ip": "192.0.2.1",
                  ...headers,
                },
              }),
            ),
          ),
        );
      for (let i = 0; i < 30; i++)
        expect((yield* call({ authorization: "Bearer capabilities-test-token" })).status).toBe(200);

      const limited = yield* call({});
      expect(limited.status).toBe(429);
      expect(limited.headers["retry-after"]).toBe("60");
      expect(limited.headers["cache-control"]).toBe("no-store");
    }).pipe(Effect.provide(RateLimiterTest)),
  ));

test("disabled layers need no platform bindings and never pretend to deliver email", async () => {
  const layers = capabilityLayers.pipe(
    Layer.provide(Layer.succeed(Capabilities, report)),
    Layer.provide(DatabaseTest),
  );

  const results = await Effect.runPromise(
    Effect.gen(function* () {
      const emitter = yield* AnalyticsEmitter;
      const mailer = yield* Mailer;
      yield* emitter.emit({ orgId: "o", projectId: "p" }, []);

      return yield* Effect.result(
        mailer.send({ to: "a@example.com", subject: "invite", text: "link" }),
      );
    }).pipe(Effect.provide(layers), Effect.scoped),
  );

  expect(results._tag).toBe("Failure");
});

test("upload ceiling rejects before reading the body or touching storage", async () => {
  const bucket = memoryBucket();
  bucket.failing = true;

  const api = artifactApi({
    legacyTokenEnabled: true,
    bucket,
    token,
    edgeCacheEnabled: false,
    cache: createArtifactCache(false),
    waitUntil: () => Effect.void,
  });

  const response = await Effect.runPromise(
    api.pipe(
      Effect.provideService(CanonicalOrigin, "http://localhost"),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("http://localhost/v8/artifacts/abc", {
            method: "PUT",
            headers: {
              authorization: "Bearer capabilities-test-token",
              "content-length": "100000001",
            },
          }),
        ),
      ),
    ),
  );

  expect(response.status).toBe(413);
  expect(bucket.objects.size).toBe(0);
});

test("cache event batches reach the selected emitter with the namespace", async () => {
  const batches: string[] = [];

  const api = artifactApi({
    legacyTokenEnabled: true,
    bucket: memoryBucket(),
    token,
    edgeCacheEnabled: false,
    cache: createArtifactCache(false),
    waitUntil: (effect) => effect.pipe(Effect.asVoid),
    emitEvents: (team, events) =>
      Effect.sync(() => {
        batches.push(`${team}:${events.length}`);
      }),
  });

  const response = await Effect.runPromise(
    api.pipe(
      Effect.provideService(CanonicalOrigin, "http://localhost"),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("http://localhost/v8/artifacts/events?teamId=project-a", {
            method: "POST",
            headers: {
              authorization: "Bearer capabilities-test-token",
              "content-type": "application/json",
            },
            body: JSON.stringify([{ sessionId: "s", source: "REMOTE", event: "HIT", hash: "abc" }]),
          }),
        ),
      ),
    ),
  );

  expect(response.status).toBe(200);
  expect(batches).toEqual(["project-a:1"]);
});

test("authentication denial audit failure returns 500 before touching artifact storage", async () => {
  const bucket = memoryBucket();
  bucket.failing = true;

  const api = artifactApi({
    bucket,
    token,
    edgeCacheEnabled: false,
    cache: createArtifactCache(false),
    waitUntil: () => Effect.void,
    auditDenial: () =>
      Effect.fail(new ApiError({ status: 500, code: "unavailable", message: "audit offline" })),
  });

  const response = await Effect.runPromise(
    api.pipe(
      Effect.provideService(CanonicalOrigin, "http://localhost"),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("http://localhost/v8/artifacts/abc", {
            headers: { authorization: "Bearer invalid" },
          }),
        ),
      ),
      Effect.map(HttpServerResponse.toWeb),
    ),
  );

  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    code: "unavailable",
    message: "Cache audit unavailable",
  });
  expect(bucket.objects.size).toBe(0);
});
