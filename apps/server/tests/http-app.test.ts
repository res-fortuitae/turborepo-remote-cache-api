/* oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Drives the Worker's HTTP entry point. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { serveRoutes } from "../src/http/app.ts";

const echo = HttpRouter.add(
  "*",
  "/*",
  Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    HttpServerResponse.text(`${request.method} ${new URL(request.url, "http://x").pathname}`),
  ),
);

const send = (request: Request, routes = echo) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const handle = yield* serveRoutes(routes);
      const response = yield* handle.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(request),
        ),
        Effect.scoped,
      );

      return HttpServerResponse.toWeb(response);
    }),
  );

test("the catch-all route receives every method and path, including the root", async () => {
  for (const [method, path] of [
    ["GET", "/"],
    ["HEAD", "/v8/artifacts/abc"],
    ["PUT", "/v8/artifacts/abc"],
    ["OPTIONS", "/v8/artifacts"],
    ["DELETE", "/projects/p/"],
    ["PATCH", "/api/auth/session"],
  ] as const) {
    const response = await send(new Request(`https://cache.example${path}`, { method }));

    expect(response.status).toBe(200);
    if (method !== "HEAD") expect(await response.text()).toBe(`${method} ${path}`);
  }
});

test("responses carry the security headers, and HSTS only over HTTPS", async () => {
  const secure = await send(new Request("https://cache.example/healthz"));
  const local = await send(new Request("http://localhost/healthz"));

  expect(secure.headers.get("x-frame-options")).toBe("DENY");
  expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000");
  expect(local.headers.get("x-content-type-options")).toBe("nosniff");
  expect(local.headers.get("strict-transport-security")).toBeNull();
});

test("an unmatched path is a 404 that is never cached", async () => {
  const routes = HttpRouter.add("GET", "/only", HttpServerResponse.text("only"));
  const response = await send(new Request("https://cache.example/other"), routes);

  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("a trailing slash matches the same route", async () => {
  const routes = HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok"));
  const response = await send(new Request("https://cache.example/healthz/"), routes);

  expect(response.status).toBe(200);
});
