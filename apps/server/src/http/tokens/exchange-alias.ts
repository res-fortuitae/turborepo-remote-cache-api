import { ApiAuthorization, OidcApi } from "@repo/api-spec";
import { HttpApiGroup } from "effect/http-api";

/** The OIDC exchange at its legacy `/api/oidc/exchange` path, served exactly like the contract's. */
export const ExchangeAliasApi = HttpApiGroup.make("oidcAlias")
  .add(OidcApi.endpoints.exchange)
  .prefix("/api")
  .middleware(ApiAuthorization);
