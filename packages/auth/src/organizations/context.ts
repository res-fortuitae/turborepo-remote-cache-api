import { checkStoredIdentity, checkEmailPolicy } from "../identity-policy.ts";
import type { SessionReader } from "../session-reader.ts";
import type { AuditInput, AuditLogService } from "@repo/audit";
import {
  schema,
  type DatabaseDrizzle,
  type DatabaseQueries,
  type DatabaseStatement,
} from "@repo/db";
import { InstancePolicy, tightenPolicy, type AuthSettings } from "@repo/deploy-config";
import * as Schema from "effect/Schema";
import { hasOrganizationPermission } from "../organization-access.ts";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, eq, gt, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { readInstancePolicy } from "../instance/policy.ts";

/** Audit, session and policy helpers shared by the organization plugins. */
export const organizationContext = (
  readSession: SessionReader,
  db: DatabaseDrizzle,
  config: AuthSettings,
  audit?: AuditLogService,
) => {
  const record = (
    input: AuditInput,
    change: (db: DatabaseQueries) => readonly DatabaseStatement[] = () => [],
  ) => {
    if (!audit) throw new APIError("SERVICE_UNAVAILABLE", { message: "Audit unavailable" });

    return Effect.runPromise(audit.commit(input, change));
  };

  const event = (
    user: { id: string; name: string },
    orgId: string,
    action: string,
    target: string,
  ): AuditInput => ({
    scope: "org",
    orgId,
    actor: { type: "user", id: user.id, display: user.name },
    action,
    target: { type: "organization", id: target },
    outcome: "allow",
    ip: "",
    userAgent: "",
    requestId: crypto.randomUUID(),
    metadata: {},
  });

  const activeOrg = async (id: string) => {
    const [state] = await db
      .select()
      .from(schema.orgLifecycle)
      .where(eq(schema.orgLifecycle.orgId, id));

    if (state?.archivedAt) throw new APIError("FORBIDDEN", { message: "Organization is archived" });
  };

  const fresh = createAuthMiddleware(async (ctx) => {
    const cached = await readSession(ctx.headers);

    if (!cached) throw new APIError("UNAUTHORIZED");

    const [live] = await db
      .select({ user: schema.user, session: schema.session })
      .from(schema.session)
      .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
      .where(
        and(
          eq(schema.session.token, cached.session.token),
          gt(schema.session.expiresAt, new Date()),
        ),
      );

    if (!live || live.user.banned || live.session.impersonatedBy) throw new APIError("FORBIDDEN");

    return { session: live };
  });

  const adminMember = async (orgId: string, userId: string) => {
    await activeOrg(orgId);

    const [member] = await db
      .select()
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId)));

    if (!member || !(await hasOrganizationPermission(db, orgId, userId, "invitation", "create")))
      throw new APIError("FORBIDDEN");

    return member;
  };

  const effectivePolicy = async (orgId: string) => {
    const instance = await readInstancePolicy(db, config);
    const [row] = await db
      .select()
      .from(schema.organizationPolicy)
      .where(eq(schema.organizationPolicy.orgId, orgId));
    return row
      ? tightenPolicy(instance, Schema.decodeUnknownSync(InstancePolicy)(row.settings))
      : instance;
  };
  const eligibleEmail = async (email: string, orgId: string) => {
    const policy = await effectivePolicy(orgId);
    checkEmailPolicy(policy, email, true);
    if (policy.allowedGithubOrgs.length) {
      const [user] = await db
        .select()
        .from(schema.user)
        .where(sql`lower(${schema.user.email}) = ${email.toLowerCase()}`);
      if (!user)
        throw new APIError("FORBIDDEN", { message: "Recipient must sign in with GitHub first" });
      await checkStoredIdentity(db, config, policy, user);
    }
  };
  const recipientEligible = async (userId: string, email: string, orgId: string) => {
    const [user] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
    if (!user || user.email.toLowerCase() !== email.toLowerCase()) throw new APIError("FORBIDDEN");
    await checkStoredIdentity(db, config, await effectivePolicy(orgId), user);
  };

  return {
    readSession,
    db,
    config,
    record,
    event,
    activeOrg,
    fresh,
    adminMember,
    effectivePolicy,
    eligibleEmail,
    recipientEligible,
  };
};

export type OrganizationContext = ReturnType<typeof organizationContext>;
