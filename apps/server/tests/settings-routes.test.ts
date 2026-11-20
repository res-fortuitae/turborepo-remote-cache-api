/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP routing over migrated SQLite. */
import { expect, test } from "bun:test";
import { IncidentPurge } from "@repo/artifacts";
import { AnomaliesTest, QuotasTest } from "@repo/artifacts/testing";
import { AuthTest } from "@repo/auth/testing";
import { AuthorizationCeilings } from "@repo/authz";
import { AuthorizationTest } from "@repo/authz/testing";
import { ArtifactSigningTest } from "@repo/credentials/testing";
import { Database, InstanceSettingsRepoLive, ProjectRepo, schema } from "@repo/db";
import { DatabaseTest } from "@repo/db/testing";
import { CanonicalOrigin } from "@repo/deploy-config";
import { Effect, Layer } from "effect";
import { sessionCookie, settingsClient, unused } from "./support/settings.ts";

const origin = "https://cache.test";

const layer = Layer.mergeAll(
  QuotasTest,
  AnomaliesTest,
  ArtifactSigningTest,
  AuthTest,
  AuthorizationTest,
  InstanceSettingsRepoLive.pipe(Layer.provide(DatabaseTest)),
  Layer.succeed(AuthorizationCeilings, {}),
  Layer.succeed(CanonicalOrigin, origin),
  unused(IncidentPurge),
  unused(ProjectRepo),
);

const quotaSettings = {
  storageBytes: null,
  bandwidthBytes: null,
  requests: null,
  onQuotaExceeded: "reject",
};

const anomalySettings = {
  enabled: true,
  readOnlyOnAlert: true,
  revokeOnAlert: false,
  minHourlyWrites: 100,
  volumeMultiplier: 5,
  maxExchangeIPs: 20,
  resume: false,
};

/** An org with project `p`, owned by user `u`, who has a live session and an impersonated one. */
const seed = Effect.gen(function* () {
  const now = new Date();
  const session = (id: string, token: string, impersonatedBy?: string) => ({
    id,
    userId: "u",
    token,
    expiresAt: new Date("2099-01-01"),
    createdAt: now,
    updatedAt: now,
    ...(impersonatedBy ? { impersonatedBy } : {}),
  });

  yield* (yield* Database).batch((q) => [
    q.insert(schema.organization).values({ id: "o", name: "O", slug: "o", createdAt: now }),
    q.insert(schema.project).values({ id: "p", orgId: "o", slug: "p", name: "P", createdAt: 0 }),
    q.insert(schema.user).values({
      id: "u",
      name: "User",
      email: "u@example.com",
      role: "member",
      createdAt: now,
      updatedAt: now,
    }),
    q.insert(schema.session).values([session("s", "token"), session("i", "imp", "admin")]),
    q
      .insert(schema.member)
      .values({ id: "m", organizationId: "o", userId: "u", role: "owner", createdAt: now }),
  ]);

  const client = yield* settingsClient;
  const cookie = yield* sessionCookie("token");
  const impersonated = yield* sessionCookie("imp");

  const send = (
    method: string,
    path: string,
    options: {
      readonly body?: unknown;
      readonly cookie?: string;
      readonly origin?: string;
      readonly contentType?: string;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    client(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          cookie: options.cookie ?? cookie,
          origin: options.origin ?? origin,
          "content-type": options.contentType ?? "application/json",
          ...options.headers,
        },
        ...(options.body === undefined
          ? {}
          : {
              body: typeof options.body === "string" ? options.body : JSON.stringify(options.body),
            }),
      }),
    );

  const json = (response: Response) =>
    Effect.promise(() => response.json() as Promise<Record<string, unknown>>);

  return { send, json, impersonated };
});

const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer)));

test("each settings path reaches its area's handler", () =>
  run(
    Effect.gen(function* () {
      const { send, json } = yield* seed;

      for (const [method, path, body, message] of [
        ["GET", "/projects/p/quotas", undefined, "Sign in required"],
        ["POST", "/projects/p/quotas", quotaSettings, "Sign in required"],
        ["GET", "/orgs/o/quotas", undefined, "Sign in required"],
        ["POST", "/orgs/o/quotas", quotaSettings, "Sign in required"],
        ["GET", "/projects/p/anomalies", undefined, "Sign in required"],
        ["POST", "/projects/p/anomalies", anomalySettings, "Sign in required"],
        ["GET", "/projects/p/signing", undefined, "Sign in required"],
        ["POST", "/projects/p/signing", { required: false }, "Sign in required"],
        ["POST", "/projects/p/signing/rotate", undefined, "Sign in required"],
        ["POST", "/projects/p/purges", { hash: "ab" }, "A live session is required"],
        ["GET", "/projects/p/purges/job-1", undefined, "A live session is required"],
        ["POST", "/projects/p/purges/job-1/confirm", undefined, "A live session is required"],
      ] as const) {
        const response = yield* send(method, path, { body, cookie: "" });

        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(yield* json(response)).toEqual({
          _tag: "Unauthorized",
          code: "unauthorized",
          message,
        });
      }
    }),
  ));

test("settings paths reject other methods", () =>
  run(
    Effect.gen(function* () {
      const { send } = yield* seed;
      const response = yield* send("DELETE", "/projects/p/quotas");

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }),
  ));

test("settings reads return their typed reports", () =>
  run(
    Effect.gen(function* () {
      const { send, json } = yield* seed;
      const quotas = yield* send("GET", "/projects/p/quotas");
      const anomalies = yield* send("GET", "/projects/p/anomalies");
      const signing = yield* send("GET", "/projects/p/signing");

      expect(quotas.status).toBe(200);
      expect(yield* json(quotas)).toMatchObject({
        project: { usage: { reservedRequests: 0, reservedTransferBytes: 0 } },
        notifications: [],
      });
      expect(yield* json(anomalies)).toEqual({
        config: {
          projectId: "p",
          enabled: true,
          readOnlyOnAlert: false,
          revokeOnAlert: false,
          minHourlyWrites: 100,
          volumeMultiplier: 5,
          maxExchangeIPs: 20,
        },
        blocked: false,
        incidents: [],
      });
      expect(yield* json(signing)).toEqual({ required: false, instanceRequired: false, keys: [] });
    }),
  ));

test("settings refusals keep their statuses and messages", () =>
  run(
    Effect.gen(function* () {
      const { send, json, impersonated } = yield* seed;
      const refusal = (response: Response) =>
        Effect.map(json(response), (body) => [response.status, body.message]);

      expect(
        yield* refusal(yield* send("GET", "/projects/p/quotas", { cookie: impersonated })),
      ).toEqual([403, "Impersonated sessions cannot manage settings"]);
      expect(
        yield* refusal(
          yield* send("POST", "/projects/p/anomalies", {
            body: anomalySettings,
            origin: "https://attacker.test",
          }),
        ),
      ).toEqual([403, "A matching Origin header is required"]);
      expect(yield* refusal(yield* send("GET", "/projects/missing/signing"))).toEqual([
        404,
        "Project not found",
      ]);

      for (const [path, message] of [
        ["/projects/p/quotas", "Invalid quota settings"],
        ["/orgs/o/quotas", "Invalid quota settings"],
        ["/projects/p/anomalies", "Invalid anomaly settings"],
        ["/projects/p/signing", "Invalid signing settings"],
      ] as const) {
        const response = yield* send("POST", path, { body: { required: "yes" } });

        expect(response.status).toBe(400);
        expect(yield* json(response)).toEqual({ _tag: "BadRequest", code: "bad_request", message });
      }

      expect(
        yield* refusal(yield* send("POST", "/projects/p/quotas", { body: "{not json" })),
      ).toEqual([400, "Invalid quota settings"]);
      expect(
        yield* refusal(
          yield* send("POST", "/orgs/o/quotas", { body: { ...quotaSettings, storageBytes: 1000 } }),
        ),
      ).toEqual([400, "Storage quota exceeds the effective organization ceiling"]);
      expect(
        yield* refusal(yield* send("POST", "/projects/p/signing", { body: { required: true } })),
      ).toEqual([409, "Generate a signing key before requiring signatures"]);

      yield* (yield* Database).query("test.demote", (q) =>
        q.update(schema.member).set({ role: "member" }),
      );

      expect(yield* refusal(yield* send("GET", "/orgs/o/quotas"))).toEqual([
        403,
        "Administrator access required",
      ]);
      expect(yield* refusal(yield* send("GET", "/projects/p/signing"))).toEqual([
        403,
        "Project admin access required",
      ]);
    }),
  ));

test("settings bodies are read as JSON whatever their content type", () =>
  run(
    Effect.gen(function* () {
      const { send } = yield* seed;
      const response = yield* send("POST", "/projects/p/quotas", {
        body: quotaSettings,
        contentType: "text/plain;charset=UTF-8",
      });

      expect(response.status).toBe(200);
    }),
  ));

test("settings changes are audited as before", () =>
  run(
    Effect.gen(function* () {
      const { send } = yield* seed;
      const headers = { "cf-connecting-ip": "203.0.113.7", "user-agent": "settings-test" };

      expect(
        (yield* send("POST", "/projects/p/quotas", { body: quotaSettings, headers })).status,
      ).toBe(200);
      expect(
        (yield* send("POST", "/projects/p/anomalies", { body: anomalySettings, headers })).status,
      ).toBe(200);
      expect((yield* send("POST", "/projects/p/signing/rotate", { headers })).status).toBe(200);
      expect(
        (yield* send("POST", "/projects/p/signing", { body: { required: true }, headers })).status,
      ).toBe(200);

      const events = yield* (yield* Database).query("test.audit", (q) =>
        q.select().from(schema.auditEvent),
      );
      const byAction = (action: string) =>
        events
          .map((row) => row.payload)
          .filter((event) => event.action === action)
          .map(
            ({ id: _id, ts: _ts, hash: _hash, prevHash: _prev, requestId: _request, ...event }) =>
              event,
          );
      const actor = { type: "user", id: "u", display: "User" };
      const common = { scope: "org", orgId: "o", projectId: "p", actor, outcome: "allow" };
      const client = { ip: "203.0.113.7", userAgent: "settings-test" };

      expect(byAction("quota.configure")).toEqual([
        expect.objectContaining({
          ...common,
          ...client,
          target: { type: "project", id: "p" },
          metadata: quotaSettings,
        }),
      ]);
      expect(byAction("security.anomaly.configure")).toEqual([
        expect.objectContaining({
          ...common,
          ...client,
          target: { type: "project", id: "p" },
          metadata: anomalySettings,
        }),
      ]);
      expect(byAction("artifact.signing.configure")).toContainEqual(
        expect.objectContaining({ ...common, ...client, target: { type: "project", id: "p" } }),
      );
    }),
  ));
