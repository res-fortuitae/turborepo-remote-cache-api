import { Context, Effect } from "effect";

export class ProjectRetentionRules extends Context.Service<
  ProjectRetentionRules,
  {
    readonly remove: (projectId: string) => Effect.Effect<boolean, unknown>;
    readonly sync: (
      projectId: string,
      prefix: string,
      days: number,
    ) => Effect.Effect<boolean, unknown>;
  }
>()("@repo/projects/ProjectRetentionRules") {}

export const artifactPrefix = (orgId: string, projectId: string) => `${orgId}/${projectId}/`;

/** The host owns R2 and revocation adapters; jobs retain no runtime binding. */
export class ProjectStorage extends Context.Service<
  ProjectStorage,
  {
    readonly list: (
      prefix: string,
      cursor?: string,
    ) => Effect.Effect<
      {
        readonly objects: readonly { readonly key: string; readonly uploaded: Date }[];
        readonly cursor?: string;
      },
      unknown
    >;
    readonly delete: (keys: readonly string[]) => Effect.Effect<void, unknown>;
    readonly invalidateCache: (projectId: string) => Effect.Effect<void, unknown>;
    readonly revoke: (projectId: string) => Effect.Effect<void, unknown>;
  }
>()("@repo/projects/ProjectStorage") {}
