import { CoordinatorClient } from "@repo/coordinator/client";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { SignJWT } from "jose";
import { KeyStore } from "../key-store.ts";
import {
  CACHE_TOKEN_ALGORITHM,
  CacheTokenConfig,
  DEFAULT_CACHE_TOKEN_TTL_SECONDS,
} from "./config.ts";
import { CacheTokenRequestInvalid } from "./errors.ts";
import { currentKey, makeKeyImporter, orgScope, projectScope } from "./keys.ts";
import { CacheTokenRequest } from "./schemas.ts";
import { CacheTokenSigner, type CacheTokenSignerService } from "./service.ts";

const decodeRequest = Schema.decodeUnknownEffect(CacheTokenRequest);

export const CacheTokenSignerLive: Layer.Layer<
  CacheTokenSigner,
  never,
  KeyStore | CacheTokenConfig | CoordinatorClient
> = Layer.effect(
  CacheTokenSigner,
  Effect.gen(function* () {
    const keyStore = yield* KeyStore;
    const config = yield* CacheTokenConfig;
    const coordinator = yield* CoordinatorClient;
    const importKey = makeKeyImporter();

    return {
      issue: Effect.fn("CacheTokenSigner.issue")(function* (input: CacheTokenRequest) {
        const request = yield* Effect.mapError(
          decodeRequest(input),
          (error) => new CacheTokenRequestInvalid({ message: error.message }),
        );

        const ttl = Math.min(
          DEFAULT_CACHE_TOKEN_TTL_SECONDS,
          config.maxTtlSeconds,
          request.maxTtlSeconds ?? Number.POSITIVE_INFINITY,
        );

        if (!(ttl > 0)) {
          return yield* new CacheTokenRequestInvalid({
            message: "token lifetime must be positive",
          });
        }

        const [org, prj] = yield* Effect.all(
          [
            coordinator.revocationEpoch(orgScope(request.org)),
            coordinator.revocationEpoch(projectScope(request.project)),
          ],
          { concurrency: 2 },
        );

        const key = yield* currentKey(Redacted.value(yield* keyStore.signingKeys));
        const privateKey = yield* importKey(key);
        const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const jti = crypto.randomUUID();
        const exp = iat + Math.floor(ttl);

        const token = yield* Effect.promise(() =>
          new SignJWT({
            org: request.org,
            prj: request.project,
            scope: request.scope,
            epoch: { org, prj },
            membership: request.membership,
            cnf: request.cnf,
            uploadIdentity: request.uploadIdentity,
          })
            .setProtectedHeader({ alg: CACHE_TOKEN_ALGORITHM, typ: "JWT", kid: key.kid })
            .setIssuer(config.issuer)
            .setAudience(config.issuer)
            .setSubject(request.subject)
            .setJti(jti)
            .setIssuedAt(iat)
            .setNotBefore(iat)
            .setExpirationTime(exp)
            .sign(privateKey),
        );

        return {
          token,
          kid: key.kid,
          principal: {
            cnf: request.cnf,
            subject: request.subject,
            uploadIdentity: request.uploadIdentity,
            org: request.org,
            project: request.project,
            scope: request.scope,
            tokenId: jti,
            issuedAt: iat,
            expiresAt: exp,
          },
        };
      }),
    } satisfies CacheTokenSignerService;
  }),
);
