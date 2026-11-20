import { Auth } from "@repo/auth";
import type { CapabilityReport } from "@repo/shared";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { Unauthorized } from "@repo/api-spec";
import { guardResponse, orInternalError } from "../api-errors.ts";
import { safeEqual } from "../cache/authentication.ts";
import { capabilitiesGuard } from "../middleware/request-guards.ts";

/**
 * Same report for signed-in console users and bearer-authenticated doctor
 * clients. The per-IP limit runs before any authentication.
 */
export const capabilitiesRoute = <E, R>(
  report: CapabilityReport,
  legacyToken: Redacted.Redacted<string> | undefined,
  authLayer: Layer.Layer<Auth, E, R>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const allowed = yield* Effect.result(capabilitiesGuard);

    if (allowed._tag === "Failure") return guardResponse(allowed.failure);

    const authorization = request.headers.authorization;
    const unauthorized = new Unauthorized({ message: "Sign in or present the instance token" });

    if (authorization !== undefined) {
      const value = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];

      if (legacyToken === undefined || !value || !safeEqual(value, Redacted.value(legacyToken)))
        return yield* unauthorized;
    } else {
      const session = yield* Auth.use((auth) => auth.getSession(new Headers(request.headers))).pipe(
        Effect.provide(authLayer),
      );

      if (Option.isNone(session)) return yield* unauthorized;
    }

    return report;
  }).pipe(Effect.withSpan("Server.capabilities"), orInternalError("Capabilities unavailable"));
