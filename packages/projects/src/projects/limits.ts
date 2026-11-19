import { Context } from "effect";

/** Host ceilings include the bucket's deployment retention and upload capability. */
export class ProjectLimits extends Context.Service<
  ProjectLimits,
  {
    readonly retentionDays: number;
    readonly maintenanceRetentionDays?: number;
    readonly maxArtifactBytes: number;
  }
>()("@repo/projects/ProjectLimits") {}
