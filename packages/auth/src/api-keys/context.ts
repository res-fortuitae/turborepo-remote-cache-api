import type { AuditLogService } from "@repo/audit";
import { schema, type DatabaseDrizzle } from "@repo/db";
import { type AuthSettings, InstancePolicy, tightenPolicy } from "@repo/deploy-config";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import type { BetterAuthInstance } from "../options.ts";
import { readInstancePolicy } from "../instance/policy.ts";
import { hasOrganizationPermission } from "../organization-access.ts";
import type { SecondaryStorageService } from "../secondary-storage.ts";
import type { ApiKeyBackground, ApiKeyEpochs } from "./services.ts";

const decodePolicy = Schema.decodeUnknownSync(InstancePolicy);
export const forbidden = () => new APIError("FORBIDDEN");

export interface ApiKeysInput {
  db: DatabaseDrizzle;
  auth: BetterAuthInstance;
  config: AuthSettings;
  storage?: SecondaryStorageService;
  epochs?: typeof ApiKeyEpochs.Service;
  background?: typeof ApiKeyBackground.Service;
  audit: AuditLogService;
}

/** Dependencies and policy helpers shared by API-key verification and the cache-key routes. */
export const apiKeyContext = (input: ApiKeysInput) => {
  const { db, auth, config, storage, epochs, background, audit } = input;
  const auditInput = (
    userId: string,
    orgId: string,
    projectId: string,
    id: string,
    action: string,
    emergency = false,
  ) => ({
    scope: "org" as const,
    orgId,
    projectId,
    actor: { type: "user" as const, id: userId, display: userId },
    action,
    target: { type: "apiKey", id },
    outcome: "allow" as const,
    ip: "",
    userAgent: "",
    requestId: crypto.randomUUID(),
    metadata: { emergency },
  });
  const policy = async (orgId: string) => {
    const parent = await readInstancePolicy(db, config);
    const [org] = await db
      .select()
      .from(schema.organizationPolicy)
      .where(eq(schema.organizationPolicy.orgId, orgId));
    return org ? tightenPolicy(parent, decodePolicy(org.settings)) : parent;
  };
  const epoch = async (scope: string) => {
    if (!epochs)
      throw new APIError("SERVICE_UNAVAILABLE", { message: "Revocation service unavailable" });
    return Effect.runPromise(epochs.read(scope));
  };
  const permitted = async (userId: string, orgId: string, action: "create" | "revoke") => {
    if (!(await hasOrganizationPermission(db, orgId, userId, "apiKey", action))) throw forbidden();
  };
  return { db, auth, storage, epochs, background, audit, auditInput, policy, epoch, permitted };
};

export type ApiKeyContext = ReturnType<typeof apiKeyContext>;
