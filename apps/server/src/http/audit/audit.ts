import { Api, Forbidden } from "@repo/api-spec";
import type { AuditFilters, AuditQueryParams } from "@repo/api-spec";
import { AuditLog, AuditReader, validateAuditSelection } from "@repo/audit";
import { Auth } from "@repo/auth";
import { Authorization } from "@repo/authz";
import { Effect, Layer, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { apiHandler, orUnavailable } from "../api-errors.ts";

type Format = "csv" | "jsonl";

const columns = [
  "id",
  "ts",
  "scope",
  "orgId",
  "projectId",
  "actor",
  "action",
  "target",
  "outcome",
  "reason",
  "ip",
  "userAgent",
  "requestId",
  "metadata",
  "prevHash",
  "hash",
] as const;

// Prefix formula characters even inside quoted fields; spreadsheet parsers still execute quoted formulas.
const csvCell = (value: unknown) => {
  const text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
  return `"${(/^[=+\-@\t\r\n]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
};

/** Org audit needs an org grant; instance audit needs an instance audit role. */
const requireAuditAccess = Effect.fn("Audit.requireAccess")(function* (
  request: HttpServerRequest.HttpServerRequest,
  orgId: string | undefined,
  permission: "audit:read" | "audit:export",
) {
  const session = yield* (yield* Auth).requireFreshSession(new Headers(request.headers));

  if (session.user.banned || session.session.impersonatedBy)
    return yield* new Forbidden({ message: "A live, non-impersonated session is required" });

  if (orgId)
    yield* (yield* Authorization).require(
      { userId: session.user.id, sessionId: session.session.id },
      permission,
      { orgId },
    );
  else if (!["auditor", "admin", "owner"].includes(session.user.role ?? "member"))
    return yield* new Forbidden({ message: "Instance audit role required" });

  return session;
});

const readPage = Effect.fn("Audit.readPage")(function* (
  request: HttpServerRequest.HttpServerRequest,
  orgId: string | undefined,
  query: typeof AuditQueryParams.Type,
) {
  yield* requireAuditAccess(request, orgId, "audit:read");

  return yield* (yield* AuditReader).page(orgId, query);
});

const exportEvents = Effect.fn("Audit.export")(function* (
  request: HttpServerRequest.HttpServerRequest,
  orgId: string | undefined,
  format: Format,
  filters: typeof AuditFilters.Type,
) {
  const session = yield* requireAuditAccess(request, orgId, "audit:export");
  const reader = yield* AuditReader;

  yield* validateAuditSelection(orgId, filters);
  // Fetch the first page before sending headers; history failures produce a 503, never a partial successful response.
  const first = yield* reader.page(orgId, { ...filters, limit: 100 });

  yield* (yield* AuditLog).commit(
    {
      scope: orgId ? "org" : "instance",
      ...(orgId ? { orgId } : {}),
      actor: { type: "user", id: session.user.id, display: session.user.name },
      action: "audit.export",
      target: { type: "audit", id: orgId ?? "instance" },
      outcome: "allow",
      ip: request.headers["cf-connecting-ip"] ?? "",
      userAgent: request.headers["user-agent"] ?? "",
      requestId: crypto.randomUUID(),
      metadata: { from: filters.from, to: filters.to, format },
    },
    () => [],
  );

  const remaining = first.nextCursor
    ? reader.export(orgId, { ...filters, cursor: first.nextCursor })
    : Stream.empty;
  const events = Stream.concat(Stream.fromIterable(first.items), remaining);
  const encoder = new TextEncoder();
  const lines = Stream.map(events, (event) =>
    encoder.encode(
      format === "jsonl"
        ? JSON.stringify(event) + "\n"
        : columns.map((key) => csvCell(event[key])).join(",") + "\r\n",
    ),
  );
  const body =
    format === "csv"
      ? Stream.concat(Stream.make(encoder.encode(columns.join(",") + "\r\n")), lines)
      : lines;

  return HttpServerResponse.stream(body, {
    contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson",
    headers: { "content-disposition": `attachment; filename="audit.${format}"` },
  });
});

/** The audit API: paginated history and audited CSV/JSONL exports. */
export const auditGroup = <E, R>(
  layer: Layer.Layer<Auth | Authorization | AuditReader | AuditLog, E, R>,
) =>
  HttpApiBuilder.group(Api, "audit", (handlers) => {
    // History is optional infrastructure: its failures are an outage, not a bad request.
    // History is optional infrastructure: its failures are an outage, not a bad request.
    const serve = apiHandler(layer, orUnavailable("Audit unavailable"));

    return handlers
      .handle("org", ({ request, params, query }) => serve(readPage(request, params.id, query)))
      .handle("instance", ({ request, query }) => serve(readPage(request, undefined, query)))
      .handle("exportOrg", ({ request, params, query }) =>
        serve(exportEvents(request, params.id, "csv", query)),
      )
      .handle("exportOrgJsonl", ({ request, params, query }) =>
        serve(exportEvents(request, params.id, "jsonl", query)),
      )
      .handle("exportInstance", ({ request, query }) =>
        serve(exportEvents(request, undefined, "csv", query)),
      )
      .handle("exportInstanceJsonl", ({ request, query }) =>
        serve(exportEvents(request, undefined, "jsonl", query)),
      );
  });
