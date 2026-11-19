import { BadRequest, CreateProjectRequest } from "@repo/api-spec";
import { schema, type Project, type TrustPolicy } from "@repo/db";
import { Clock, Effect, Schema } from "effect";
import type { ProjectActor } from "./actor.ts";
import type { ProjectContext } from "./context.ts";

const decodeCreate = Schema.decodeUnknownEffect(CreateProjectRequest);

/** Project creation, including the default GitHub trust policies. */
export const createOperations = ({
  limits,
  event,
  requirePermission,
  mutationPolicy,
  checkTrustPolicy,
  present,
  uniqueSlug,
  commitMutation,
  syncRetention,
}: ProjectContext) => ({
  create: Effect.fn("Projects.create")(function* (
    actor: ProjectActor,
    orgId: string,
    input: typeof CreateProjectRequest.Type,
  ) {
    yield* requirePermission(actor, "create", orgId);

    const decoded = yield* decodeCreate(input).pipe(
      Effect.mapError(() => new BadRequest({ message: "Invalid project" })),
    );

    const policy = yield* mutationPolicy(actor, orgId);
    yield* uniqueSlug(orgId, decoded.slug);

    const row = {
      id: crypto.randomUUID(),
      orgId,
      slug: decoded.slug,
      name: decoded.name.trim(),
      description: decoded.description ?? null,
      retentionDays: Math.min(
        decoded.retentionDays ?? limits.retentionDays,
        limits.retentionDays,
        policy.retentionDays,
      ),
      maxArtifactBytes: Math.min(
        decoded.maxArtifactBytes ?? limits.maxArtifactBytes,
        limits.maxArtifactBytes,
        policy.quotaBytes,
      ),
      createdAt: yield* Clock.currentTimeMillis,
      archivedAt: null,
      firstHitAt: null,
      lastSeenAt: null,
    } satisfies Project;

    const defaultBodies: TrustPolicy["body"][] =
      decoded.github === undefined
        ? []
        : [
            {
              issuer: "https://token.actions.githubusercontent.com",
              ttlSeconds: 600,
              label: "GitHub default branch",
              claims: {
                aud: [decoded.github.audience],
                repository: [decoded.github.repository],
                repository_id: [decoded.github.repositoryId],
                repository_owner_id: [decoded.github.repositoryOwnerId],
                ref: [`refs/heads/${decoded.github.defaultBranch}`],
                event_name: ["push"],
              },
              scope: "read write",
            },
            {
              issuer: "https://token.actions.githubusercontent.com",
              ttlSeconds: 600,
              label: "GitHub pull requests",
              claims: {
                aud: [decoded.github.audience],
                repository: [decoded.github.repository],
                repository_id: [decoded.github.repositoryId],
                repository_owner_id: [decoded.github.repositoryOwnerId],
                sub: [`repo:${decoded.github.repository}:pull_request`],
              },
              scope: "read",
            },
          ];

    for (const body of defaultBodies) {
      yield* checkTrustPolicy({ ...body, provider: "github", enabled: true }, policy);
    }
    const defaults: TrustPolicy[] = defaultBodies.map((body) => ({
      id: crypto.randomUUID(),
      projectId: row.id,
      provider: "github",
      enabled: true,
      createdBy: actor.userId,
      createdAt: row.createdAt,
      body,
    }));

    yield* commitMutation(
      {
        ...event(actor, orgId, "create", row.id),
        metadata: { defaultTrustPolicyIds: defaults.map((policy) => policy.id) },
      },
      (db) => [
        db.insert(schema.project).values(row),
        db.insert(schema.projectRetention).values({ projectId: row.id, scannedAt: 0 }),
        ...defaults.map((policy) => db.insert(schema.trustPolicy).values(policy)),
      ],
    );

    yield* syncRetention(row, policy);

    return present(row, policy);
  }),
});
