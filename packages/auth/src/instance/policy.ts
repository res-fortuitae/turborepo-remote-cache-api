import { schema, type DatabaseDrizzle } from "@repo/db";
import {
  InstancePolicy,
  defaultInstancePolicy,
  clampPolicy,
  type AuthSettings,
} from "@repo/deploy-config";
import { eq } from "drizzle-orm";
import * as Schema from "effect/Schema";

export const decodePolicy = Schema.decodeUnknownSync(InstancePolicy);

export const readInstancePolicy = async (db: DatabaseDrizzle, config: AuthSettings) => {
  const [row] = await db
    .select()
    .from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, 1));

  return clampPolicy(
    row === undefined ? defaultInstancePolicy : decodePolicy(row.settings),
    config.identityCeilings ?? {},
  );
};
