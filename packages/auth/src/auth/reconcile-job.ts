import { AuditLog } from "@repo/audit";
import { Database, schema } from "@repo/db";
import { eq, lt } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { Auth } from "./service.ts";

/** Reuses the configured plugin adapter so reconciliation sees the same model mappings. */
export const reconcileAuthAuditJob = Effect.gen(function* () {
  const auth = yield* Auth;
  const reconciled = yield* auth.reconcileAudit;
  const database = yield* Database;
  const audit = yield* AuditLog;
  const expired = yield* database.query("Audit.expiredElevations", (db) =>
    db
      .select()
      .from(schema.orgElevation)
      .where(lt(schema.orgElevation.expiresAt, Date.now()))
      .limit(100),
  );
  for (const elevation of expired) {
    yield* audit.commit(
      {
        scope: "org",
        orgId: elevation.orgId,
        actor: { type: "system", id: "elevation-expiry", display: "Elevation expiry" },
        action: "instance.org.elevation.ended",
        target: { type: "elevation", id: elevation.id },
        outcome: "allow",
        ip: "",
        userAgent: "",
        requestId: crypto.randomUUID(),
        metadata: { userId: elevation.userId, expiresAt: elevation.expiresAt },
      },
      (db) => [
        db.insert(schema.authAuditResolution).values({ id: `elevation:${elevation.id}` }),
        db.delete(schema.orgElevation).where(eq(schema.orgElevation.id, elevation.id)),
      ],
    );
  }
  return { reconciled, expiredElevations: expired.length };
});
