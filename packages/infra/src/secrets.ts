import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import { infraConfig, planOnly } from "./config.ts";

/** Cloudflare allows one Secrets Store per account; Alchemy adopts it and never deletes it. */
export const SecretStore = Cloudflare.SecretsStore.Store("SecretStore");

/**
 * The store is shared by every stage in the account, so secret names carry
 * the stage. Values come from the deploy environment (root `.env` or CI).
 */
const storeSecret = Effect.fn("Infra.storeSecret")(function* (
  variable: string,
  value: Redacted.Redacted<string>,
) {
  const { stage } = yield* infraConfig;
  const store = yield* SecretStore;

  return { store, name: `${stage}_${variable}`, value };
});

const requiredSecret = (id: string, variable: string) =>
  Cloudflare.SecretsStore.Secret(
    id,
    planOnly(
      Config.Redacted(variable).pipe(
        Effect.orDie,
        Effect.flatMap((value) => storeSecret(variable, value)),
      ),
    ),
  );

/**
 * Secrets whose feature may not be configured yet. Planning skips them when
 * the variable is unset; the runtime declaration only names the binding.
 */
const optionalSecret = (id: string, variable: string) =>
  Effect.suspend(() =>
    globalThis.__ALCHEMY_RUNTIME__
      ? Effect.map(requiredSecret(id, variable), Option.some)
      : Config.option(Config.Redacted(variable)).pipe(
          Effect.orDie,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeedNone,
              onSome: (value) =>
                Effect.map(
                  Cloudflare.SecretsStore.Secret(id, storeSecret(variable, value)),
                  Option.some,
                ),
            }),
          ),
        ),
  );

/** Current cache-token signing key. Rotation (STV-445) adds versioned keys alongside it. */
export const SigningKey = requiredSecret("SigningKey", "CACHE_TOKEN_SIGNING_KEY");

export const BetterAuthSecret = requiredSecret("BetterAuthSecret", "BETTER_AUTH_SECRET");

export const GitHubOAuthSecret = optionalSecret("GitHubOAuthSecret", "GITHUB_OAUTH_CLIENT_SECRET");

/** Basin is unavailable in restricted jurisdictions; the token stays unset there. */
export const R2LifecycleToken = optionalSecret("R2LifecycleToken", "R2_LIFECYCLE_API_TOKEN");

export const BasinSqlToken = optionalSecret("BasinSqlToken", "BASIN_SQL_TOKEN");
