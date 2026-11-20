import {
  Api,
  BadRequest,
  Forbidden,
  RateLimited,
  ServiceUnavailable,
  Unauthorized,
} from "@repo/api-spec";
import { type DeveloperTokenError, DeveloperTokens } from "@repo/credentials";
import { Effect, type Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { apiHandler, orUnavailable, retryLater } from "../api-errors.ts";

/** A refusal as the contract error with its status, keeping the `code` released CLIs read. */
const refusal = ({ status, code }: DeveloperTokenError) => {
  switch (status) {
    case 400:
      return new BadRequest({ code, message: "Invalid developer token request" });
    case 401:
      return new Unauthorized({ code, message: "Sign in to issue a developer token" });
    case 429:
      return new RateLimited({ code, message: "Too many developer token requests" });
    case 503:
      return new ServiceUnavailable({ code, message: "Developer tokens unavailable" });
    default:
      return new Forbidden({ code, message: "Developer token denied" });
  }
};

/**
 * Developer tokens for signed-in users. Refusals keep their `code`, and 429s
 * carry `retry-after`.
 */
export const developerTokensGroup = <E, R>(layer: Layer.Layer<DeveloperTokens, E, R>) =>
  HttpApiBuilder.group(Api, "developerTokens", (handlers) => {
    const serve = apiHandler(layer, orUnavailable("Developer tokens unavailable", "unavailable"));

    return handlers.handle("issue", ({ request, payload }) =>
      serve(
        DeveloperTokens.use((tokens) => tokens.issue(payload, new Headers(request.headers))).pipe(
          Effect.catchTag("DeveloperTokenError", (error) => {
            const contractError = refusal(error);

            return contractError instanceof RateLimited
              ? Effect.succeed(retryLater(contractError, 60))
              : Effect.fail(contractError);
          }),
        ),
      ),
    );
  });
