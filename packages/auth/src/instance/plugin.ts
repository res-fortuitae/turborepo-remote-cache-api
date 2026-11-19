import type { SessionReader } from "../session-reader.ts";
import type { AuditLogService } from "@repo/audit";
import type { DatabaseDrizzle } from "@repo/db";
import type { AuthSettings } from "@repo/deploy-config";

import { adminRequestGuard } from "./admin-guard.ts";
import { instanceContext } from "./context.ts";
import { elevationEndpoints } from "./elevation-endpoints.ts";
import { organizationEndpoints } from "./organization-endpoints.ts";
import { settingsEndpoints } from "./settings-endpoints.ts";

export const instancePlugin = (
  readSession: SessionReader,
  db: DatabaseDrizzle,
  config: AuthSettings,
  audit?: AuditLogService,
) => {
  const context = instanceContext(readSession, db, config, audit);
  const settings = settingsEndpoints(context);
  const organizations = organizationEndpoints(context);
  const elevations = elevationEndpoints(context);

  return {
    id: "instance-policy",
    endpoints: {
      instanceNotifications: settings.instanceNotifications,
      instanceSettings: settings.instanceSettings,
      updateInstanceSettings: settings.updateInstanceSettings,
      listInstanceOrganizations: organizations.listInstanceOrganizations,
      listElevations: elevations.listElevations,
      leaveElevation: elevations.leaveElevation,
      createInstanceOrganization: organizations.createInstanceOrganization,
      elevateOrganization: elevations.elevateOrganization,
      manageInstanceOrganization: organizations.manageInstanceOrganization,
      setInstanceRole: settings.setInstanceRole,
    },
    hooks: {
      before: [adminRequestGuard(context)],
    },
  };
};
