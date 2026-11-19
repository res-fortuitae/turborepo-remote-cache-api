import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { AuditLog } from "@repo/audit";
import type { ServerLayers } from "../../../layers/index.ts";
import { ApiError } from "../responses.ts";

/** Audit a rejected cache credential (401) to the instance log. */
export const makeAuditDenial =
  ({ auditLayer, databaseLayer }: ServerLayers) =>
  (error: ApiError) =>
    Effect.gen(function* () {
      const audit = yield* AuditLog;
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* audit.commit(
        {
          scope: "instance",
          actor: { type: "system", id: "cache-api", display: "Cache API" },
          action: "cache.authentication",
          target: { type: "cache", id: "cache-api" },
          outcome: "deny",
          reason: error.code,
          ip: request.headers["cf-connecting-ip"] ?? "",
          userAgent: request.headers["user-agent"] ?? "",
          requestId: crypto.randomUUID(),
          metadata: { method: request.method, status: error.status },
        },
        () => [],
      );
    }).pipe(
      Effect.provide(auditLayer.pipe(Layer.provide(databaseLayer))),
      Effect.mapError(
        () =>
          new ApiError({
            status: 500,
            code: "unavailable",
            message: "Cache audit unavailable",
          }),
      ),
    );
