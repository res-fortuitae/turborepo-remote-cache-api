import type { AuditInput } from "@repo/audit";
import { Context, type Effect } from "effect";

export const quotaLeaseMillis = 300_000;
export class QuotaDefaults extends Context.Service<
  QuotaDefaults,
  { readonly storageBytes: (org: string) => Effect.Effect<number, unknown> }
>()("@repo/artifacts/QuotaDefaults") {}
export interface QuotaScope {
  readonly orgId: string;
  readonly projectId: string;
}
export interface QuotaSettings {
  readonly storageBytes: number | null;
  readonly bandwidthBytes: number | null;
  readonly requests: number | null;
  readonly onQuotaExceeded: "reject" | "evict-oldest";
}
export const dayOf = (now: number) => Math.floor(now / 86400000) * 86400000;
export const base: QuotaSettings = {
  storageBytes: null,
  bandwidthBytes: null,
  requests: null,
  onQuotaExceeded: "reject",
};
export const systemEvent = (scope: QuotaScope, action: string): AuditInput => ({
  scope: "org",
  ...scope,
  actor: { type: "system", id: "quota", display: "Quota maintenance" },
  action,
  target: { type: "project", id: scope.projectId },
  outcome: "allow",
  ip: "",
  userAgent: "",
  requestId: crypto.randomUUID(),
  metadata: {},
});
