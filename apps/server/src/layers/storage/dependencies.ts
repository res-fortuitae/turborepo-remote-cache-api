import type { WorkerBindings } from "../../runtime/bindings.ts";
import type { PlatformLayers } from "../platform.ts";
import type { AuditLayers } from "../audit.ts";
import type { NotificationLayers } from "../notifications.ts";
import type { AnalyticsLayers } from "../analytics.ts";
import type { IdentityLayers } from "../identity.ts";

/** The bindings and layers the storage domains build on. */
export type StorageDependencies = Pick<
  WorkerBindings &
    PlatformLayers &
    AuditLayers &
    NotificationLayers &
    AnalyticsLayers &
    IdentityLayers,
  | "bucket"
  | "lifecycleToken"
  | "authSecret"
  | "env"
  | "coordinator"
  | "originLayer"
  | "authConfig"
  | "databaseLayer"
  | "coordinatorLayer"
  | "limitsLayer"
  | "auditLayer"
  | "notificationsLayer"
  | "recordDeleted"
  | "authorizationLayer"
>;
