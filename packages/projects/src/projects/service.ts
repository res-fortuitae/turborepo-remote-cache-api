import { Context, Effect, Layer } from "effect";
import { projectContext } from "./context.ts";
import { createOperations } from "./create.ts";
import { grantOperations } from "./grants.ts";
import { readOperations } from "./read.ts";
import { trustPolicyOperations } from "./trust-policies.ts";
import { updateOperations } from "./update.ts";

const projects = Effect.gen(function* () {
  const context = yield* projectContext;

  return {
    ...trustPolicyOperations(context),
    ...grantOperations(context),
    ...createOperations(context),
    ...readOperations(context),
    ...updateOperations(context),
  };
});

export class Projects extends Context.Service<Projects, Effect.Success<typeof projects>>()(
  "@repo/projects/Projects",
) {}

export const ProjectsLive = Layer.effect(Projects, projects);
