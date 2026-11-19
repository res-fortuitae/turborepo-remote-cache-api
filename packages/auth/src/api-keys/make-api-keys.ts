import { apiKeyContext, type ApiKeysInput } from "./context.ts";
import { cacheKeyRoutes } from "./cache-key-routes.ts";
import { verifyApiKey } from "./verify.ts";

export const makeApiKeys = (input: ApiKeysInput) => {
  const context = apiKeyContext(input);

  return { handle: cacheKeyRoutes(context), verify: verifyApiKey(context) };
};

export type ApiKeys = ReturnType<typeof makeApiKeys>;
