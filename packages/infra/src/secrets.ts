import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext } from "alchemy";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import { infraConfig, planOnly } from "./config.ts";

/** Cloudflare allows one Secrets Store per account; Alchemy adopts it and never deletes it. */
export const SecretStore = Cloudflare.SecretsStore.Store("SecretStore");

type Secret = Effect.Success<ReturnType<typeof Cloudflare.SecretsStore.Secret>>;

/** Secrets declared earlier, oldest first; optional ones may be absent. */
type Earlier<R> = ReadonlyArray<Effect.Effect<Secret | Option.Option<Secret>, never, R>>;

/**
 * The store is shared by every stage in the account, so secret names carry
 * the stage. Values come from the deploy environment (root `.env` or CI).
 *
 * Locally, Alchemy seeds each secret through its own workerd proxy onto the
 * same SQLite file, and concurrent seeds fail with SQLITE_BUSY. In dev each
 * secret's comment names the latest earlier secret present, so Alchemy seeds
 * them one at a time; deployed secrets carry no comment.
 */
const storeSecret = Effect.fn("Infra.storeSecret")(function* <R>(
  variable: string,
  value: Redacted.Redacted<string>,
  earlier: Earlier<R>,
) {
  const { stage } = yield* infraConfig;
  const { dev } = yield* AlchemyContext;
  const store = yield* SecretStore;
  const name = `${stage}_${variable}`;

  let previous: Secret | undefined;

  for (const secret of dev ? earlier : []) {
    const declared = yield* secret;

    if (!Option.isOption(declared)) previous = declared;
    else if (Option.isSome(declared)) previous = declared.value;
  }

  if (previous === undefined) return { store, name, value };

  const comment = Output.map(previous.secretName, (after) => `Seeded after ${after}`);

  return { store, name, value, comment };
});

const requiredSecret = <R = never>(id: string, variable: string, earlier: Earlier<R> = []) =>
  Cloudflare.SecretsStore.Secret(
    id,
    planOnly(
      Config.Redacted(variable).pipe(
        Effect.orDie,
        Effect.flatMap((value) => storeSecret(variable, value, earlier)),
      ),
    ),
  );

/**
 * Secrets whose feature may not be configured yet. Planning skips them when
 * the variable is unset; the runtime declaration only names the binding.
 */
const optionalSecret = <R>(id: string, variable: string, earlier: Earlier<R>) =>
  Effect.suspend(() =>
    globalThis.__ALCHEMY_RUNTIME__
      ? Effect.map(requiredSecret(id, variable, earlier), Option.some)
      : Config.option(Config.Redacted(variable)).pipe(
          Effect.orDie,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeedNone,
              onSome: (value) =>
                Effect.map(
                  Cloudflare.SecretsStore.Secret(id, storeSecret(variable, value, earlier)),
                  Option.some,
                ),
            }),
          ),
        ),
  );

/** Current cache-token signing key. Rotation (STV-445) adds versioned keys alongside it. */
export const SigningKey = requiredSecret("SigningKey", "CACHE_TOKEN_SIGNING_KEY");

export const BetterAuthSecret = requiredSecret("BetterAuthSecret", "BETTER_AUTH_SECRET", [
  SigningKey,
]);

export const GitHubOAuthSecret = optionalSecret("GitHubOAuthSecret", "GITHUB_OAUTH_CLIENT_SECRET", [
  BetterAuthSecret,
]);

/** Basin is unavailable in restricted jurisdictions; the token stays unset there. */
export const R2LifecycleToken = optionalSecret("R2LifecycleToken", "R2_LIFECYCLE_API_TOKEN", [
  BetterAuthSecret,
  GitHubOAuthSecret,
]);

export const BasinSqlToken = optionalSecret("BasinSqlToken", "BASIN_SQL_TOKEN", [
  BetterAuthSecret,
  GitHubOAuthSecret,
  R2LifecycleToken,
]);
