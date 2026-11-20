/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Bun HTTP integration boundary. */
import { expect, test } from "bun:test";
import { ExchangeResponse } from "@repo/api-spec";
import { AuditLogD1Only } from "@repo/audit";
import {
  ArtifactEncryptionSecret,
  ArtifactSigning,
  ArtifactSigningLive,
  CacheTokensTest,
  CacheTokenVerifier,
  DpopVerifierLive,
  ExchangeAnomalies,
} from "@repo/credentials";
import {
  Database,
  ProjectRepoLive,
  TrustPolicyRepoLive,
  InstanceSettingsRepoLive,
  ReplayGuardLive,
  schema,
} from "@repo/db";
import { DatabaseTest } from "@repo/db/testing";
import { CanonicalOrigin, OidcAudience, defaultInstancePolicy } from "@repo/deploy-config";
import {
  OidcExchange,
  OidcExchangeLive,
  ExchangeConfigLive,
  OidcVerifierLive,
  OidcVerifierConfig,
  BuiltinIssuerRegistry,
  JwksCacheTest,
  TrustPolicyMatcherLive,
  PolicyGuardrailsLive,
  GITHUB_ACTIONS_ISSUER,
} from "@repo/oidc";
import { ExchangeRateLimiter as RateLimiter } from "@repo/ratelimit";
import { sql } from "drizzle-orm";
import { Effect, Layer, Redacted, Schema } from "effect";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  compactVerify,
  createLocalJWKSet,
  generateKeyPair,
  exportJWK,
  SignJWT,
  decodeJwt,
  type JSONWebKeySet,
  type JWTPayload,
} from "jose";
import { cacheTokenJwksRoute } from "../src/http/tokens/oidc.ts";
import { exchangeClient } from "./support/exchange.ts";

const issuer = GITHUB_ACTIONS_ISSUER;
const api = "https://cache.test";
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "ci", alg: "RS256" };

const token = (extra: JWTPayload = {}, expires = 1120) =>
  Effect.promise(() =>
    new SignJWT({
      repository_id: "1",
      repository_owner_id: "2",
      event_name: "push",
      ref: "refs/heads/main",
      ...extra,
    })
      .setProtectedHeader({ alg: "RS256", kid: "ci" })
      .setIssuer(issuer)
      .setAudience(api)
      .setSubject("repo:org/repo:ref:refs/heads/main")
      .setJti(crypto.randomUUID())
      .setIssuedAt(1000)
      .setNotBefore(1000)
      .setExpirationTime(expires)
      .sign(keys.privateKey),
  );

const policy = {
  issuer,
  claims: { aud: [api], repository_id: ["1"], repository_owner_id: ["2"], event_name: ["push"] },
  scope: "read write" as const,
  ttlSeconds: 600,
};

const network = (issuer: string) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            request.url.endsWith("openid-configuration")
              ? {
                  issuer,
                  jwks_uri: `${issuer === "https://accounts.google.com" ? "https://www.googleapis.com" : issuer}/keys`,
                }
              : { keys: [jwk] },
          ),
        ),
      ),
    ),
  );

const deps = (issuer: string) =>
  Layer.mergeAll(
    CacheTokensTest,
    DpopVerifierLive.pipe(Layer.provide(ReplayGuardLive)),
    AuditLogD1Only,
    ArtifactSigningLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          AuditLogD1Only,
          Layer.succeed(ArtifactEncryptionSecret, {
            get: Effect.succeed(Redacted.make("test-secret")),
          }),
        ),
      ),
    ),
    ProjectRepoLive,
    TrustPolicyRepoLive,
    InstanceSettingsRepoLive,
    ExchangeConfigLive,
    TrustPolicyMatcherLive,
    PolicyGuardrailsLive,
    OidcVerifierLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          network(issuer),
          BuiltinIssuerRegistry,
          JwksCacheTest,
          ReplayGuardLive,
          Layer.succeed(OidcVerifierConfig, {
            allowedIssuers: [issuer],
            maxTokenAgeSeconds: 600,
            clockSkewSeconds: 30,
          }),
        ),
      ),
    ),
    Layer.succeed(CanonicalOrigin, api),
    Layer.succeed(OidcAudience, [api]),
  );

type Env = Database | CacheTokenVerifier | OidcExchange | ArtifactSigning;

type Serve = (
  body: unknown,
  options?: { raw?: string; dpop?: string; method?: string; path?: string },
) => Effect.Effect<Response, unknown, OidcExchange>;

const scenario = (
  task: (serve: Serve, limit: (key: string) => void) => Effect.Effect<void, unknown, Env>,
  activeIssuer = issuer,
  anomalyPort?: typeof ExchangeAnomalies.Service,
) => {
  let blocked = "";

  const rate = Layer.succeed(RateLimiter, {
    allow: (key: string) => Effect.succeed(key !== blocked),
  });

  const layer = OidcExchangeLive.pipe(
    Layer.provideMerge(deps(activeIssuer)),
    Layer.provide(rate),
    Layer.provide(anomalyPort ? Layer.succeed(ExchangeAnomalies, anomalyPort) : Layer.empty),
    Layer.provideMerge(DatabaseTest),
    Layer.provideMerge(TestClock.layer()),
    Layer.provide(
      Layer.mergeAll(Layer.succeed(CanonicalOrigin, api), Layer.succeed(OidcAudience, [api])),
    ),
  );

  return Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.adjust(1_000_000);
      const db = yield* Database;
      yield* db.batch((db) => [
        db
          .insert(schema.organization)
          .values({ id: "org", name: "Org", slug: "org", createdAt: new Date(0) }),
        db
          .insert(schema.project)
          .values({ id: "p", orgId: "org", name: "Project", slug: "p", createdAt: 0 }),
        db
          .insert(schema.project)
          .values({ id: "other", orgId: "org", name: "Other", slug: "other", createdAt: 0 }),
        db.insert(schema.trustPolicy).values({
          id: "policy",
          projectId: "p",
          provider: "github",
          body: policy,
          createdBy: "admin",
          createdAt: 0,
        }),
      ]);

      const client = yield* exchangeClient();
      const serve: Serve = (body, options = {}) =>
        client(
          new Request(`${api}${options.path ?? "/oidc/exchange"}`, {
            method: options.method ?? "POST",
            headers: {
              "cf-connecting-ip": "127.0.0.1",
              ...(options.dpop === undefined ? {} : { dpop: options.dpop }),
            },
            body: options.method === "GET" ? undefined : (options.raw ?? JSON.stringify(body)),
          }),
        );

      yield* task(serve, (key) => {
        blocked = key;
      });
    }).pipe(Effect.provide(layer)),
  );
};

const body = (token: string, project = "p") => ({ token, team: "org", project });

const auditRows = Effect.gen(function* () {
  const db = yield* Database;

  return yield* db.query("test.audit", (db) => db.select().from(schema.auditEvent));
});

test("exchange verifies CI signature/replay, issues epoch JWT with bounded TTL and audits without secrets", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const ci = yield* token({ extra_secret: "never-audit-me" });
      const response = yield* serve(body(ci));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");

      const result = Schema.decodeUnknownSync(ExchangeResponse)(
        yield* Effect.promise(() => response.json()),
      );

      expect(result).toMatchObject({
        api,
        team: "org",
        project: "p",
        scope: "read write",
        expiresAt: "1970-01-01T00:19:10.000Z",
      });
      const jwt = Redacted.value(result.token);
      const verifier = yield* CacheTokenVerifier;
      expect(yield* verifier.verify(jwt)).toMatchObject({
        org: "org",
        project: "p",
        scope: "read write",
      });
      expect(decodeJwt(jwt).epoch).toEqual({ org: 0, prj: 0 });
      const replay = yield* serve(body(ci));
      expect(replay.status).toBe(403);
      expect(yield* Effect.promise(() => replay.json())).toEqual({
        _tag: "Forbidden",
        code: "forbidden",
        message: "Exchange denied",
      });
      const rows = yield* auditRows;
      expect(rows.map((row) => row.payload.outcome)).toEqual(["allow", "deny"]);
      const recorded = JSON.stringify(rows);
      expect(recorded).not.toContain(ci);
      expect(recorded).not.toContain(jwt);
      expect(recorded).not.toContain("never-audit-me");
      expect(recorded).toContain("verification_replay");
    }),
  ));

test("only requested project policies grant; denials retain closest failed claims", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      expect((yield* serve(body(yield* token(), "other"))).status).toBe(403);
      expect((yield* serve(body(yield* token({ repository_id: "999" })))).status).toBe(403);
      const rows = yield* auditRows;
      expect(JSON.stringify(rows)).toContain("repository_id");
      expect(JSON.stringify(rows)).toContain("closestPolicyId");
    }),
  ));

test("required signing delivers the key to writers and omits it from downgraded exchanges", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const db = yield* Database;
      yield* db.batch((db) => [
        db.insert(schema.instanceSettings).values({
          id: 1,
          settings: {
            ...defaultInstancePolicy,
            allowedEmailDomains: [],
            allowedGithubOrgs: [],
            allowedOidcIssuers: [issuer],
            requireArtifactSigning: true,
          },
          schemaVersion: 1,
          updatedAt: 0,
        }),
      ]);
      const signing = yield* ArtifactSigning;
      yield* signing.rotate("org", "p", {
        scope: "org",
        orgId: "org",
        projectId: "p",
        actor: { type: "user", id: "admin", display: "Admin" },
        action: "artifact.signing.rotate",
        target: { type: "project", id: "p" },
        outcome: "allow",
        ip: "",
        userAgent: "",
        requestId: "rotation",
        metadata: {},
      });
      const write = yield* serve(body(yield* token()));
      expect(write.status).toBe(200);
      expect(yield* Effect.promise(() => write.json())).toMatchObject({
        scope: "read write",
        signatureKey: expect.any(String),
      });

      const read = yield* serve(body(yield* token({ fork: true })));
      expect(read.status).toBe(200);
      const payload = yield* Effect.promise(() => read.json());
      expect(payload).toMatchObject({ scope: "read" });
      expect(payload).not.toHaveProperty("signatureKey");
      expect(payload).not.toHaveProperty("previousSignatureKeys");
      expect(
        (yield* auditRows).filter((row) => row.payload.action === "artifact.signing.access"),
      ).toHaveLength(1);
    }),
  ));

test("public JWKS serves only public verification keys for cache JWTs", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const exchange = yield* serve(body(yield* token()));
      expect(exchange.status).toBe(200);
      const result = Schema.decodeUnknownSync(ExchangeResponse)(
        yield* Effect.promise(() => exchange.json()),
      );
      const verifier = yield* CacheTokenVerifier;
      const route = cacheTokenJwksRoute(Layer.succeed(CacheTokenVerifier, verifier));
      const request = (method: string) =>
        route.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request(`${api}/.well-known/jwks.json`, { method })),
          ),
          Effect.map(HttpServerResponse.toWeb),
        );
      const response = yield* request("GET");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const jwks = (yield* Effect.promise(() => response.json())) as JSONWebKeySet;
      expect(jwks.keys).toHaveLength(1);
      expect(jwks.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA", use: "sig" });
      expect(jwks.keys[0]).not.toHaveProperty("d");
      yield* Effect.promise(() =>
        compactVerify(Redacted.value(result.token), createLocalJWKSet(jwks)),
      );
      const post = yield* request("POST");
      expect(post.status).toBe(405);
      expect(post.headers.get("allow")).toBe("GET");
    }),
  ));

test("archived project is read-only; deleted projects and archived orgs cannot exchange", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const db = yield* Database;
      yield* db.batch((db) => [db.update(schema.project).set({ archivedAt: 1 })]);
      const archived = yield* serve(body(yield* token()));
      expect(
        Schema.decodeUnknownSync(ExchangeResponse)(yield* Effect.promise(() => archived.json()))
          .scope,
      ).toBe("read");
      yield* db.batch((db) => [
        db.insert(schema.projectDeletion).values({ projectId: "p", orgId: "org", requestedAt: 1 }),
      ]);
      expect((yield* serve(body(yield* token()))).status).toBe(403);
      yield* db.batch((db) => [
        db.insert(schema.orgLifecycle).values({ orgId: "org", archivedAt: 1 }),
      ]);
      expect((yield* serve(body(yield* token(), "other"))).status).toBe(403);
    }),
  ));

test("live guardrails reject weakened identities and binding cannot silently downgrade", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      expect((yield* serve(body(yield* token()), { dpop: "unverified-proof" })).status).toBe(403);
      const db = yield* Database;
      yield* db.batch((db) => [
        db.update(schema.trustPolicy).set({ body: { ...policy, claims: { aud: [api] } } }),
      ]);
      expect((yield* serve(body(yield* token()))).status).toBe(403);
      yield* db.batch((db) => [
        db.update(schema.trustPolicy).set({ body: { ...policy, requireBoundTokens: true } }),
      ]);
      expect((yield* serve(body(yield* token()))).status).toBe(403);
      yield* db.batch((db) => [
        db.insert(schema.instanceSettings).values({
          id: 1,
          settings: {
            ...defaultInstancePolicy,
            allowedEmailDomains: [],
            allowedGithubOrgs: [],
            allowedOidcIssuers: [issuer],
            requireArtifactSigning: true,
          },
          schemaVersion: 1,
          updatedAt: 0,
        }),
      ]);
      expect((yield* serve(body(yield* token()))).status).toBe(403);
    }),
  ));

test("IP/org limits, invalid or oversized JSON and methods have safe no-store responses", () =>
  scenario((serve, limit) =>
    Effect.gen(function* () {
      limit("oidc:ip:127.0.0.1");
      expect((yield* serve(body(yield* token()))).status).toBe(429);
      limit("oidc:org:org");
      expect((yield* serve(body("invalid"))).status).toBe(403);
      expect((yield* serve(body(yield* token(), "other"))).status).toBe(403);
      const org = yield* serve(body(yield* token()));
      expect(org.status).toBe(429);
      expect(org.headers.get("retry-after")).toBe("60");
      limit("");

      // The contract rejects invalid and oversized bodies before the exchange runs.
      for (const raw of ["{broken", "x".repeat(30_000)]) {
        const response = yield* serve({}, { raw });
        expect(response.status).toBe(400);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(((yield* Effect.promise(() => response.json())) as { code: string }).code).toBe(
          "bad_request",
        );
      }

      expect((yield* serve({}, { method: "GET" })).status).toBe(405);
    }),
  ));

test("overlapping policies choose minimum TTL/read scope; changed write restrictions fail closed", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const db = yield* Database;
      yield* db.batch((db) => [
        db.insert(schema.trustPolicy).values({
          id: "readonly",
          projectId: "p",
          provider: "github",
          body: { ...policy, scope: "read", ttlSeconds: 10 },
          createdBy: "admin",
          createdAt: 0,
        }),
      ]);
      const response = yield* serve(body(yield* token()));

      const result = Schema.decodeUnknownSync(ExchangeResponse)(
        yield* Effect.promise(() => response.json()),
      );

      expect(result.scope).toBe("read");
      expect(result.expiresAt).toBe("1970-01-01T00:16:50.000Z");
      yield* db.batch((db) => [
        db.insert(schema.instanceSettings).values({
          id: 1,
          schemaVersion: 1,
          settings: {
            ...defaultInstancePolicy,
            allowedEmailDomains: [],
            allowedGithubOrgs: [],
            allowedOidcIssuers: [issuer],
            oidcWriteWorkflowRefs: ["org/repo/.github/workflows/cache.yml@refs/heads/main"],
          },
          updatedAt: 0,
        }),
        db.update(schema.trustPolicy).set({ enabled: false }),
      ]);
      expect((yield* serve(body(yield* token()))).status).toBe(403);
    }),
  ));

test("audit persistence failure prevents returning credentials", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const db = yield* Database;
      yield* db.query("test.breakAudit", (db) => db.run(sql`DROP TABLE audit_event`));
      const response = yield* serve(body(yield* token()));
      expect(response.status).toBe(503);
      const payload = yield* Effect.promise(() => response.json());
      expect(payload).toEqual({
        _tag: "ServiceUnavailable",
        code: "unavailable",
        message: "Exchange unavailable",
      });
    }),
  ));

test("a lower live instance TTL clamps existing policy grants", () =>
  scenario((serve) =>
    Effect.gen(function* () {
      const db = yield* Database;
      yield* db.batch((db) => [
        db.insert(schema.instanceSettings).values({
          id: 1,
          schemaVersion: 1,
          settings: {
            ...defaultInstancePolicy,
            allowedEmailDomains: [],
            allowedGithubOrgs: [],
            allowedOidcIssuers: [issuer],
            maxTokenTtlSeconds: 300,
          },
          updatedAt: 0,
        }),
      ]);
      const response = yield* serve(body(yield* token({}, 1600)));
      expect(response.status).toBe(200);

      const result = Schema.decodeUnknownSync(ExchangeResponse)(
        yield* Effect.promise(() => response.json()),
      );

      expect(result.expiresAt).toBe("1970-01-01T00:21:40.000Z");
    }),
  ));

test("Google assertion without jti/nbf exchanges through real policy, signer and redacted audit", () => {
  const google = "https://accounts.google.com";

  return scenario(
    (serve) =>
      Effect.gen(function* () {
        const db = yield* Database;
        yield* db.batch((db) => [
          db.insert(schema.instanceSettings).values({
            id: 1,
            schemaVersion: 1,
            updatedAt: 0,
            settings: {
              ...defaultInstancePolicy,
              allowedEmailDomains: [],
              allowedGithubOrgs: [],
              allowedOidcIssuers: [google],
            },
          }),
          db.update(schema.trustPolicy).set({
            provider: "google",
            body: {
              issuer: google,
              claims: { aud: [api], sub: ["123456789"] },
              scope: "read",
              ttlSeconds: 600,
            },
          }),
        ]);

        const ci = yield* Effect.promise(() =>
          new SignJWT({
            iss: google,
            aud: api,
            sub: "123456789",
            iat: 1000,
            exp: 4600,
            custom_secret: "never-persist",
          })
            .setProtectedHeader({ alg: "RS256", kid: "ci" })
            .sign(keys.privateKey),
        );

        const response = yield* serve(body(ci));
        expect(response.status).toBe(200);

        const result = Schema.decodeUnknownSync(ExchangeResponse)(
          yield* Effect.promise(() => response.json()),
        );

        expect(
          yield* (yield* CacheTokenVerifier).verify(Redacted.value(result.token)),
        ).toMatchObject({ org: "org", project: "p", scope: "read" });
        expect((yield* serve(body(ci))).status).toBe(403);
        const rows = yield* auditRows;
        expect(rows[0]?.payload.metadata).toMatchObject({
          claims: { iss: google, sub: "123456789" },
        });
        expect(JSON.stringify(rows)).not.toContain("never-persist");
        expect(JSON.stringify(rows)).not.toContain(ci);
      }),
    google,
  );
});

test.each(["/oidc/exchange", "/api/oidc/exchange"])(
  "exchange binds JWTs to the ephemeral key on %s",
  (path) =>
    scenario((serve) =>
      Effect.gen(function* () {
        const pair = yield* Effect.promise(() => generateKeyPair("ES256"));
        const publicKey = yield* Effect.promise(() => exportJWK(pair.publicKey));
        const proof = yield* Effect.promise(() =>
          new SignJWT({ htm: "POST", htu: `${api}${path}` })
            .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: publicKey })
            .setIssuedAt(1000)
            .setJti(crypto.randomUUID())
            .sign(pair.privateKey),
        );
        const db = yield* Database;
        yield* db.batch((db) => [
          db.update(schema.trustPolicy).set({ body: { ...policy, requireBoundTokens: true } }),
        ]);
        const response = yield* serve(body(yield* token()), { dpop: proof, path });
        expect(response.status).toBe(200);
        const result = Schema.decodeUnknownSync(ExchangeResponse)(
          yield* Effect.promise(() => response.json()),
        );
        const verifier = yield* CacheTokenVerifier;
        const principal = yield* verifier.verify(Redacted.value(result.token));
        expect(principal.cnf?.jkt).toHaveLength(43);
        expect(principal.uploadIdentity?.repositoryId).toBe("1");
        expect(principal.uploadIdentity?.ref).toBe("refs/heads/main");
        expect(decodeJwt(Redacted.value(result.token)).cnf).toEqual(principal.cnf);
        expect((yield* serve(body(yield* token()), { dpop: proof, path })).status).toBe(403);
        expect((yield* serve(body(yield* token()), { path })).status).toBe(403);
      }),
    ),
);

test("anomaly containment denies a verified writer before issuing a cache token", () => {
  const observations: boolean[] = [];
  return scenario(
    (serve) =>
      Effect.gen(function* () {
        const response = yield* serve(body(yield* token()));
        expect(response.status).toBe(403);
        expect(observations).toEqual([false]);
        const rows = yield* auditRows;
        expect(JSON.stringify(rows)).toContain("anomaly_containment");
      }),
    issuer,
    {
      checkWrite: (org, project, identity) =>
        Effect.sync(() => {
          expect([org, project, identity.repositoryId]).toEqual(["org", "p", "1"]);
          return true;
        }),
      observe: (_org, _project, allowed) =>
        Effect.sync(() => {
          observations.push(allowed);
        }),
    },
  );
});
