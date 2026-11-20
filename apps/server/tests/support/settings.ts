import { ProjectSettingsApi } from "@repo/api-spec";
import { type Context, Effect, Layer } from "effect";
import { HttpApi } from "effect/http-api";
import { projectSettingsGroup } from "../../src/http/admin/settings.ts";
import { apiClient } from "./http-api.ts";

/**
 * Serve the project settings group as the Worker does, over the services the
 * test provides, so every request sees the test's seeded database.
 */
export const settingsClient = apiClient(
  HttpApi.make("RemoteCache").add(ProjectSettingsApi),
  projectSettingsGroup({
    quotas: Layer.empty,
    anomalies: Layer.empty,
    signing: Layer.empty,
    purges: Layer.empty,
  }),
);

/** The cookie for a Better Auth session `token`, signed with the test auth secret. */
export const sessionCookie = (token: string) =>
  Effect.promise(async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("auth-test-secret-0123456789abcdef0123456789"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));

    return `better-auth.session_token=${encodeURIComponent(`${token}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`)}`;
  });

/** A placeholder for a service the test never calls; any use fails the test. */
export const unused = <I, S>(key: Context.Key<I, S>) =>
  Layer.succeed(
    key,
    // SAFETY: the proxy throws on any member access, so nothing relies on its shape.
    new Proxy(
      {},
      {
        get: (_, member) => {
          throw new Error(`${key.key}.${String(member)} is not under test`);
        },
      },
    ) as S,
  );
