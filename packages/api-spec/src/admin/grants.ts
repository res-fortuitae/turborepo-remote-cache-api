import * as Schema from "effect/Schema";
import { Id, ProjectRole, Timestamp } from "../common.ts";

export const GrantRequest = Schema.Struct({
  principalType: Schema.Literals(["user", "team"]),
  principalId: Id,
  role: ProjectRole,
});

export const ProjectGrant = Schema.Struct({
  ...GrantRequest.fields,
  projectId: Id,
  grantedBy: Id,
  createdAt: Timestamp,
});

export const ProjectGrants = Schema.Array(ProjectGrant);

/** Directory visible only to callers authorized to manage this project's grants. */
export const ProjectAccessDirectory = Schema.Struct({
  members: Schema.Array(
    Schema.Struct({
      id: Id,
      userId: Id,
      role: Schema.String,
      createdAt: Timestamp,
      user: Schema.Struct({
        id: Id,
        name: Schema.String,
        email: Schema.String,
        image: Schema.NullOr(Schema.String),
      }),
    }),
  ),
  groups: Schema.Array(Schema.Struct({ id: Id, name: Schema.String, createdAt: Timestamp })),
  groupMembers: Schema.Array(Schema.Struct({ id: Id, teamId: Id, userId: Id })),
  roles: Schema.Array(
    Schema.Struct({
      id: Id,
      role: Schema.String,
      permission: Schema.Struct({ project: Schema.Array(Schema.String) }),
    }),
  ),
});

export type ProjectGrant = typeof ProjectGrant.Type;
