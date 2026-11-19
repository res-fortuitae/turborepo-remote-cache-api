import { Clock, Context, Effect, Layer } from "effect";
import { maintenanceContext } from "./context.ts";
import { advanceProjectDeletion } from "./deletion.ts";
import { pruneHistory } from "./history.ts";
import { sweepRetention } from "./retention.ts";

const maintenance = Effect.gen(function* () {
  const context = yield* maintenanceContext;

  return {
    /** Bounded history cleanup and one page each of project deletion and retention. */
    tick: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* pruneHistory(context, now);
      yield* advanceProjectDeletion(context, now);
      yield* sweepRetention(context, now);
    }),
  };
});

export class ProjectMaintenance extends Context.Service<
  ProjectMaintenance,
  Effect.Success<typeof maintenance>
>()("@repo/projects/ProjectMaintenance") {}

export const ProjectMaintenanceLive = Layer.effect(ProjectMaintenance, maintenance);
