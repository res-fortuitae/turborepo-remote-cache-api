import { RateLimiter, betterAuthRateLimitStorage } from "@repo/ratelimit";
import {
  ApiKeyLookup,
  ApiKeyEpochs,
  ApiKeyBackground,
  ApiKeyVerificationError,
} from "../api-keys/services.ts";
import { makeApiKeys } from "../api-keys/make-api-keys.ts";
import { reconcileAuthAudit } from "../audit-adapter.ts";
import { AuditLog } from "@repo/audit";
import { Database, schema } from "@repo/db";
import { AuthConfig } from "@repo/deploy-config";
import { invitationMessage, Mailer } from "@repo/mailer";
import { and, eq, gt } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { makeBetterAuth } from "../options.ts";
import { SecondaryStorage } from "../secondary-storage.ts";
import { callBetterAuth, toBetterAuthStorage } from "./better-auth.ts";
import { authHandler } from "./handler.ts";
import { Auth, Unauthenticated, type AuthService } from "./service.ts";

/**
 * Builds one Better Auth instance per layer build. Workers resolve the D1
 * binding per request, so the app builds this layer per request.
 * `SecondaryStorage` is optional; without it sessions are read from D1.
 */
export const AuthLive: Layer.Layer<
  Auth | ApiKeyLookup,
  never,
  Database | AuthConfig | Mailer | AuditLog | RateLimiter
> = Layer.effectContext(
  Effect.gen(function* () {
    const config = yield* AuthConfig;
    const epochs = yield* Effect.serviceOption(ApiKeyEpochs);
    const background = yield* Effect.serviceOption(ApiKeyBackground);
    const database = yield* Database;
    const storage = yield* Effect.serviceOption(SecondaryStorage);
    // Required now so hooks can use them without changing the layer type:
    // email (STV-495) and audit (STV-458).
    const mailer = yield* Mailer;
    const audit = yield* AuditLog;

    const limiter = yield* RateLimiter;

    const auth = makeBetterAuth({
      rateLimitStorage: betterAuthRateLimitStorage(limiter),
      config,
      audit,
      db: database.drizzle,
      secondaryStorage: Option.getOrUndefined(Option.map(storage, toBetterAuthStorage)),
      sendInvitation: (email, org, url) =>
        Effect.runPromise(
          mailer.send(invitationMessage(email, org, url)).pipe(
            Effect.as(true),
            Effect.catchTag("MailerError", () => Effect.succeed(false)),
          ),
        ),
      // Promise callback is the boundary from Better Auth into our Effect service.
      sendMagicLink: (email, url) =>
        Effect.runPromise(
          mailer.send({
            to: email,
            subject: "Sign in to Turborepo Remote Cache",
            text: `Sign in using this link (expires in 10 minutes):\n\n${url}`,
          }),
        ),
    });

    const getSession = (headers: Headers) =>
      callBetterAuth("Auth.getSession", () =>
        auth.api.getSession({ headers, query: { disableCookieCache: true } }),
      ).pipe(Effect.map(Option.fromNullishOr));

    const requireSession = (headers: Headers) =>
      Effect.flatMap(
        getSession(headers),
        Option.match({
          onNone: () => Effect.fail(new Unauthenticated({ reason: "missing" })),
          onSome: Effect.succeed,
        }),
      );

    const requireFreshSession = Effect.fn("Auth.requireFreshSession")(function* (
      headers: Headers,
      allowDevice = false,
    ) {
      const session = yield* requireSession(headers);
      const now = new Date(yield* Clock.currentTimeMillis);

      const rows = yield* database.query("Auth.requireFreshSession", (db) =>
        db
          .select({ user: schema.user, session: schema.session })
          .from(schema.session)
          .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
          .where(
            and(eq(schema.session.token, session.session.token), gt(schema.session.expiresAt, now)),
          )
          .limit(1),
      );

      const live = rows[0];

      if (
        live === undefined ||
        live.user.banned ||
        (!allowDevice && live.session.token.startsWith("device_"))
      )
        return yield* new Unauthenticated({ reason: "revoked" });

      return {
        ...session,
        user: { ...session.user, ...live.user },
        session: { ...session.session, ...live.session },
      };
    });

    const keys = makeApiKeys({
      db: database.drizzle,
      auth,
      config,
      audit,
      storage: Option.getOrUndefined(storage),
      epochs: Option.getOrUndefined(epochs),
      background: Option.getOrUndefined(background),
    });

    const handler = authHandler({
      auth,
      config,
      limiter,
      keys,
      getSession,
      requireFreshSession,
    });

    return Context.make(Auth, {
      reconcileAudit: callBetterAuth("reconcileAudit", async () =>
        reconcileAuthAudit((await auth.$context).adapter, database.drizzle, audit),
      ),
      handler,
      getSession,
      requireSession,
      requireFreshSession,
      revokeSessions: (headers) =>
        Effect.asVoid(
          callBetterAuth("Auth.revokeSessions", () => auth.api.revokeSessions({ headers })),
        ),
    } satisfies AuthService).pipe(
      Context.add(ApiKeyLookup, {
        verify: (key) =>
          Effect.tryPromise({
            try: () => keys.verify(key),
            catch: () => new ApiKeyVerificationError({ cause: "Invalid or unavailable API key" }),
          }),
      }),
    );
  }),
);
