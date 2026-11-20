import { type Database, schema } from "@repo/db";
import { and, asc, isNotNull, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { AuditLogError } from "../audit-log/service.ts";

export const VERIFY_PAGE_SIZE = 1000;

export const createIntegrityQueries = (database: typeof Database.Service) => {
  const query = <A>(operation: string, run: Parameters<typeof database.query<A>>[1]) =>
    database
      .query(operation, run)
      .pipe(
        Effect.mapError(
          (error) => new AuditLogError({ operation: error.operation, cause: error.cause }),
        ),
      );

  const heads = query("AuditIntegrity.heads", (db) =>
    db
      .select({
        chain: schema.auditEvent.chain,
        sequence: schema.auditEvent.sequence,
        id: schema.auditEvent.id,
        hash: schema.auditEvent.hash,
      })
      .from(schema.auditEvent)
      .where(
        and(
          isNotNull(schema.auditEvent.chain),
          sql`not exists (select 1 from audit_event later where later.chain = audit_event.chain and later.sequence > audit_event.sequence)`,
        ),
      )
      .orderBy(asc(schema.auditEvent.chain)),
  );

  return { query, heads };
};
