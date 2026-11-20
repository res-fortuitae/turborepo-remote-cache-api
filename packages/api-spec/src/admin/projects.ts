import * as Schema from "effect/Schema";
import { Id, NonNegativeInteger, PositiveInteger, Timestamp } from "../common.ts";

export const ProjectSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  Schema.isMaxLength(64),
);

const ProjectName = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(100));
const ProjectDescription = Schema.String.check(Schema.isMaxLength(2000));
const ProjectLimit = PositiveInteger.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER));

export const CreateProjectRequest = Schema.Struct({
  slug: ProjectSlug,
  name: ProjectName,
  description: Schema.optional(ProjectDescription),
  retentionDays: Schema.optional(ProjectLimit),
  maxArtifactBytes: Schema.optional(ProjectLimit),
  github: Schema.optional(
    Schema.Struct({
      repository: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)),
      repositoryId: Schema.String.check(Schema.isPattern(/^[0-9]+$/)),
      repositoryOwnerId: Schema.String.check(Schema.isPattern(/^[0-9]+$/)),
      defaultBranch: Schema.NonEmptyString,
      audience: Schema.NonEmptyString,
    }),
  ),
});

export const DeleteProjectRequest = Schema.Struct({ confirmation: Id });

export const UpdateProjectRequest = Schema.Struct({
  slug: Schema.optional(ProjectSlug),
  name: Schema.optional(ProjectName),
  description: Schema.optional(Schema.NullOr(ProjectDescription)),
  retentionDays: Schema.optional(ProjectLimit),
  maxArtifactBytes: Schema.optional(ProjectLimit),
  archived: Schema.optional(Schema.Boolean),
});

export const Project = Schema.Struct({
  id: Id,
  orgId: Id,
  slug: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.NullOr(Schema.String),
  retentionDays: PositiveInteger,
  maxArtifactBytes: PositiveInteger,
  createdAt: Timestamp,
  archivedAt: Schema.NullOr(Timestamp),
  /** First successful cache read; drives onboarding's live check. */
  firstHitAt: Schema.NullOr(Timestamp),
  lastSeenAt: Schema.NullOr(Timestamp),
});

/** Ledger totals for a project's stored artifacts. */
export const ProjectStorage = Schema.Struct({
  projectId: Id,
  bytes: NonNegativeInteger,
  objects: NonNegativeInteger,
  lastUploadAt: Schema.NullOr(Timestamp),
  reconciledAt: Schema.NullOr(Timestamp),
  /** Set while durable deletion removes the project's artifacts. */
  deletionRequestedAt: Schema.NullOr(Timestamp),
  /** Effective ceilings: deployment limits tightened by instance and org policy. */
  limits: Schema.Struct({
    quotaBytes: PositiveInteger,
    maxRetentionDays: PositiveInteger,
    maxArtifactBytes: PositiveInteger,
  }),
});

export const ArtifactSigningStatus = Schema.Struct({
  required: Schema.Boolean,
  instanceRequired: Schema.Boolean,
  keys: Schema.Array(
    Schema.Struct({
      id: Id,
      createdAt: NonNegativeInteger,
      retiredAt: Schema.NullOr(NonNegativeInteger),
    }),
  ),
});

/** A request to require, or stop requiring, signed artifact uploads. */
export const ArtifactSigningRequest = Schema.Struct({ required: Schema.Boolean });

export const QuotaSettings = Schema.Struct({
  storageBytes: Schema.NullOr(ProjectLimit),
  bandwidthBytes: Schema.NullOr(ProjectLimit),
  requests: Schema.NullOr(ProjectLimit),
  onQuotaExceeded: Schema.Literals(["reject", "evict-oldest"]),
});
export const QuotaUsage = Schema.Struct({
  storageBytes: NonNegativeInteger,
  bandwidthBytes: NonNegativeInteger,
  requests: NonNegativeInteger,
  reservedBytes: NonNegativeInteger,
  /** Uploads holding a reservation, counted against the request budget. */
  reservedRequests: Schema.optional(NonNegativeInteger),
  /** Bytes reserved against the bandwidth budget by uploads in progress. */
  reservedTransferBytes: Schema.optional(NonNegativeInteger),
});
export const QuotaStatus = Schema.Struct({
  org: Schema.Struct({ usage: QuotaUsage, limits: QuotaSettings }),
  project: Schema.Struct({ usage: QuotaUsage, limits: QuotaSettings }),
  overLimit: Schema.Boolean,
  day: Timestamp,
  eviction: Schema.NullOr(
    Schema.Struct({
      id: Id,
      state: Schema.Literals(["scanning", "deleting", "complete"]),
      removed: NonNegativeInteger,
      removedBytes: NonNegativeInteger,
    }),
  ),
});

/** A quota alert kept for the signed-in user when mail delivery is unavailable. */
export const QuotaNotification = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  kind: Schema.String,
  detail: Schema.String,
  createdAt: Schema.Number,
});

/** Quota status with the signed-in user's quota alerts for the org. */
export const QuotaReport = Schema.Struct({
  ...QuotaStatus.fields,
  notifications: Schema.Array(QuotaNotification),
});

export const ProjectList = Schema.Struct({
  items: Schema.Array(Project),
  nextCursor: Schema.NullOr(Schema.String),
});

export type Project = typeof Project.Type;
