/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Requests cross from Bun's fetch into the Effect handler at this test boundary. */
import { expect, test } from "bun:test";
import { CanonicalOrigin } from "@repo/deploy-config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { apiApp, serveRoutes } from "../src/http/app.ts";
import { makeCacheApi } from "../src/http/cache/artifact-api.ts";
import { createArtifactCache } from "../src/http/cache/edge-cache.ts";
import { inProcessTarget, memoryBucket } from "./support/in-process.ts";

// The router matches paths case-insensitively, decodes them, folds duplicate
// slashes and skips long parameters; the cache API answers by the raw path.
const auth = { authorization: "Bearer secret" };

test("paths the router normalizes keep the cache API's raw-path answers", async () => {
  const target = inProcessTarget("secret");
  const answer = async (path: string, init: RequestInit = {}) => {
    const response = await target.fetch(path, { ...init, headers: { ...auth, ...init.headers } });

    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      body: await response.text(),
    };
  };
  const notFound = {
    status: 404,
    cacheControl: "no-store",
    body: JSON.stringify({ code: "not_found", message: "Not found" }),
  };
  const invalidHash = {
    status: 400,
    cacheControl: "no-store",
    body: JSON.stringify({ code: "bad_request", message: "Invalid artifact hash" }),
  };
  const notAllowed = (method: string) => ({
    status: 405,
    cacheControl: "no-store",
    body: JSON.stringify({ code: "method_not_allowed", message: `${method} not allowed` }),
  });

  expect(await answer("/V8/ARTIFACTS/STATUS")).toEqual(notFound);
  expect(await answer("/v8//artifacts/status")).toEqual(notFound);
  expect(await answer("/v8/%61rtifacts/status")).toEqual(notFound);
  expect(await answer("/V8/X/UPLOADS", { method: "POST" })).toEqual(notFound);
  expect(await answer("/v8/artifacts/STATUS")).toEqual(invalidHash);
  expect(await answer("/v8/artifacts/st%61tus")).toEqual(invalidHash);
  expect(await answer("/v8/artifacts/%61bc")).toEqual(invalidHash);
  expect(await answer("/v8/artifacts/events")).toEqual(notAllowed("GET"));
  expect(await answer("/v8/artifacts/status", { method: "HEAD" })).toEqual(notAllowed("HEAD"));
  expect(await answer("/v8/artifacts/status", { method: "POST" })).toEqual(notAllowed("POST"));
  expect(await answer("/v8/artifacts")).toEqual(notAllowed("GET"));
  expect(await answer("/v8/artifacts/abc", { method: "POST" })).toEqual(notAllowed("POST"));
  expect(await answer("/v8/artifacts/abc", { method: "DELETE" })).toEqual(notAllowed("DELETE"));
  expect(await answer("/v8/artifacts/status/")).toEqual({
    status: 200,
    cacheControl: "no-store",
    body: JSON.stringify({ status: "enabled" }),
  });
});

test("hashes longer than a router parameter are still served", async () => {
  const bucket = memoryBucket();
  const target = inProcessTarget("secret", bucket);
  const hash = "Ab".repeat(128);

  const put = await target.fetch(`/v8/artifacts/${hash}`, {
    method: "PUT",
    headers: auth,
    body: "artifact",
  });
  expect(put.status).toBe(202);
  expect(bucket.objects.has(`default/${hash.toLowerCase()}`)).toBe(true);

  const head = await target.fetch(`/v8/artifacts/${hash}`, { method: "HEAD", headers: auth });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe("8");

  const get = await target.fetch(`/v8/artifacts/${hash}`, { headers: auth });
  expect(get.status).toBe(200);
  expect(await get.text()).toBe("artifact");

  const tooLong = await target.fetch(`/v8/artifacts/${"a".repeat(257)}`, { headers: auth });
  expect(tooLong.status).toBe(400);
});

test("CORS preflights are answered for every cache path without credentials", async () => {
  const target = inProcessTarget("secret");

  for (const path of [
    "/v8/artifacts",
    "/v8/artifacts/status",
    "/v8/artifacts/abc",
    "/v8/artifacts/not-a-hash",
    "/v8/x/uploads",
    "/v8/x/uploads/upload-id/parts/1",
    "/v8/x/uploads/upload-id/complete",
  ]) {
    const response = await target.fetch(path, { method: "OPTIONS" });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("no-store");
  }

  const outside = await target.fetch("/v9/artifacts", { method: "OPTIONS" });
  expect(outside.status).toBe(404);
});

test("the Worker's router serves contract groups, then the 405 rule, then the cache API", async () => {
  const Api = HttpApi.make("RoutingTest").add(
    HttpApiGroup.make("projects").add(
      HttpApiEndpoint.get("projects", "/projects", { success: Schema.String }),
    ),
  );
  const projects = HttpApiBuilder.group(Api, "projects", (handlers) =>
    handlers.handle("projects", () => Effect.succeed("projects")),
  );
  const cache = makeCacheApi({
    legacyTokenEnabled: true,
    bucket: memoryBucket(),
    token: Redacted.make("secret"),
    edgeCacheEnabled: false,
    cache: createArtifactCache(false),
    waitUntil: () => Effect.void,
  });
  const handle = await Effect.runPromise(
    serveRoutes(Layer.mergeAll(apiApp(Api, projects, cache.fallback), cache.routes)),
  );
  const send = (path: string, init: RequestInit = {}) =>
    handle.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request(`https://cache.example${path}`, init)),
      ),
      Effect.provideService(CanonicalOrigin, "https://cache.example"),
      Effect.scoped,
      Effect.map(HttpServerResponse.toWeb),
      Effect.runPromise,
    );

  expect(await (await send("/projects")).json()).toBe("projects");

  const disallowed = await send("/projects", { method: "DELETE" });
  expect(disallowed.status).toBe(405);
  expect(disallowed.headers.get("allow")).toBe("GET");

  const upload = await send("/v8/artifacts/abc", {
    method: "PUT",
    headers: { ...auth, "content-length": "8" },
    body: "artifact",
  });
  expect(upload.status).toBe(202);
  expect(await upload.json()).toEqual({ urls: ["https://cache.example/v8/artifacts/abc"] });

  const download = await send("/v8/artifacts/ABC", { headers: auth });
  expect(download.status).toBe(200);
  expect(download.headers.get("cache-control")).toBe("no-store");
  expect(download.headers.get("x-frame-options")).toBe("DENY");
  expect(await download.text()).toBe("artifact");

  expect((await send("/v8/artifacts/abc", { method: "POST", headers: auth })).status).toBe(405);
  expect((await send("/v2/user")).status).toBe(404);
  expect(await (await send("/elsewhere")).json()).toEqual({
    code: "not_found",
    message: "Not found",
  });
});
