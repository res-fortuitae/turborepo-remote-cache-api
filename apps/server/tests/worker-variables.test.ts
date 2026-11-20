import { expect, test } from "bun:test";
import { resolveCapabilities } from "@repo/infra";
import example from "../../../deploy.config.example.ts";
import { workerVariables } from "../src/config/worker-variables.ts";

const capabilities = (workersPlan: "free" | "paid") =>
  resolveCapabilities(
    { dev: false, catalogToken: true, sqlToken: true, features: {} },
    { workersPlan, zonePlan: "pro" },
  );

test("settings keep their types, so the Worker reads them without decoding", () => {
  const variables = workerVariables({
    config: {
      ...example,
      groups: { maxGroups: 5, maxMembersPerGroup: 50 },
      limits: { ...example.limits, maintenanceRetentionDays: 7 },
    },
    dev: true,
    stage: "dev",
    capabilities: capabilities("paid"),
  });

  expect(variables.LOCAL_RUNTIME).toBe(true);
  expect(variables.PROJECT_RETENTION_DAYS).toBe(example.limits.artifactRetentionDays);
  expect(variables.MAINTENANCE_RETENTION_DAYS).toBe(7);
  expect(variables.GROUP_LIMITS).toEqual({ maxGroups: 5, maxMembersPerGroup: 50 });
  expect(variables.CAPABILITIES.workersPlan).toBe("paid");
});

test("absent settings are left out, since local workerd rejects a binding without a value", () => {
  const variables = workerVariables({
    config: example,
    dev: false,
    stage: "staging",
    capabilities: capabilities("free"),
  });

  expect(variables.EMAIL_FROM).toBeUndefined();
  expect(variables.R2_LIFECYCLE_BUCKET).toBeUndefined();
  expect(variables.R2_LIFECYCLE_JURISDICTION).toBeUndefined();
  expect(variables.AUDIT_SQL_BUCKET).toBeUndefined();
  expect(Object.values(variables)).not.toContain(undefined);
});

test("direct uploads are capped by the deployment's capabilities", () => {
  const config = {
    ...example,
    limits: { ...example.limits, maxDirectUploadBytes: 500_000_000 },
  };

  const free = workerVariables({
    config,
    dev: false,
    stage: "s",
    capabilities: capabilities("free"),
  });

  expect(free.MAX_DIRECT_UPLOAD_BYTES).toBe(100_000_000);
});

test("lifecycle rules carry the storage jurisdiction", () => {
  const variables = workerVariables({
    config: { ...example, jurisdiction: "eu" },
    dev: false,
    stage: "production",
    capabilities: capabilities("paid"),
    lifecycle: { accountId: "account", bucketName: "bucket" },
  });

  expect(variables.R2_LIFECYCLE_ACCOUNT_ID).toBe("account");
  expect(variables.R2_LIFECYCLE_BUCKET).toBe("bucket");
  expect(variables.R2_LIFECYCLE_JURISDICTION).toBe("eu");
});
