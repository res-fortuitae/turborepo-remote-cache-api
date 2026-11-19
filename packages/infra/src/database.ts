import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { infraConfig, planOnly } from "./config.ts";

/** System of record: tenants, identities, credentials, audit and analytics rollups. */
export const Database = Cloudflare.D1.Database(
  "Database",
  planOnly(
    Effect.gen(function* () {
      const { jurisdiction } = yield* infraConfig;

      // Jurisdiction is fixed at creation; never add a location hint.
      return {
        jurisdiction,
        // Root scripts own the working directory; keep persisted migration paths portable.
        migrations: "./packages/db/migrations",
      };
    }),
  ),
);
