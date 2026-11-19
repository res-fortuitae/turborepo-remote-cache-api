import { describe, expect, test } from "bun:test";
import { Auth } from "@repo/auth";
import { AuthTest } from "@repo/auth/testing";
import { Effect, Layer } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import { serveRoutes } from "../src/http/app.ts";
import { authRoute, authRoutes } from "../src/http/auth/auth.ts";

const serve = <E>(request: Request, layer: Layer.Layer<Auth, E>) =>
  // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- bun:test executes Effects at this test boundary.
  Effect.runPromise(
    authRoute(layer).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
      Effect.map(HttpServerResponse.toWeb),
    ),
  );

describe("auth route", () => {
  test("owns only /api/auth paths", async () => {
    // SAFETY: the route under test only calls `handler`.
    const reached = (path: string) =>
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- bun:test executes Effects at this test boundary.
      Effect.runPromise(
        Effect.gen(function* () {
          const handle = yield* serveRoutes(
            Layer.mergeAll(
              authRoutes(
                Layer.succeed(Auth, {
                  handler: () => Effect.succeed(new Response("auth")),
                } as never),
              ),
              HttpRouter.add("*", "/*", HttpServerResponse.text("other")),
            ),
          );
          const response = yield* handle.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(new Request(`http://localhost${path}`)),
            ),
            Effect.scoped,
          );

          return yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
        }),
      );

    expect(await reached("/api/auth")).toBe("auth");
    expect(await reached("/api/auth/get-session")).toBe("auth");
    expect(await reached("/api/authz")).toBe("other");
    expect(await reached("/v8/artifacts/status")).toBe("other");
  });

  test("forwards requests to Better Auth", async () => {
    const response = await serve(new Request("http://localhost/api/auth/ok"), AuthTest);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  test("returns null for get-session without a cookie", async () => {
    const response = await serve(new Request("http://localhost/api/auth/get-session"), AuthTest);

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  });

  test("answers 500 when the auth layer can't be built", async () => {
    const broken = Layer.effect(Auth, Effect.fail("no binding"));
    const response = await serve(new Request("http://localhost/api/auth/ok"), broken);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      code: "internal_error",
      message: "Authentication is unavailable",
    });
  });
});
