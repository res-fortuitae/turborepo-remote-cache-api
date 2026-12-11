import { useState } from "react";
import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@repo/ui/components/card";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@repo/ui/components/field";
import { Input } from "@repo/ui/components/input";
import { Textarea } from "@repo/ui/components/textarea";
import { Checkbox } from "@repo/ui/components/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@repo/ui/components/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/tabs";
import {
  ErrorState,
  LoadingRows,
  PageHeader,
  formatBytes,
  formatDate,
} from "../components/common.tsx";
import { ConfirmDialog, NativeSelect, useAction } from "../components/forms.tsx";
import { authClient } from "../lib/auth-client.ts";
import {
  banUser,
  elevate,
  instanceOrgs,
  instancePolicy,
  listInstanceUsers,
  revokeSessions,
  saveInstancePolicy,
  unbanUser,
  type InstanceOrg,
  type InstanceUser,
  type Policy,
} from "../lib/instance.ts";
import { href, navigate } from "../lib/router.tsx";
import { useResource } from "../lib/use-resource.ts";

const fallbackLabel = (name: string) =>
  name.replace(/([A-Z])/g, " $1").replace(/^./, (value) => value.toUpperCase());

const POLICY_FIELDS: Record<
  string,
  { label: string; description: string; ceiling?: string; unit?: string }
> = {
  cacheRequestsPerMinute: {
    label: "Cache requests per minute",
    description: "Rate limit for cache requests from one client.",
    ceiling: "maxCacheRequestsPerMinute",
    unit: "requests/min",
  },
  maxQueryHashes: {
    label: "Hashes per query",
    description: "Most artifact hashes a client may check in one request.",
    ceiling: "maxQueryHashes",
  },
  orgCreation: {
    label: "Who can create organizations",
    description:
      "“anyone” lets every signed-in user create one; “admins” restricts it to instance admins.",
  },
  allowedEmailDomains: {
    label: "Allowed email domains",
    description:
      "Only users with these email domains can sign up. Leave empty to allow any domain.",
  },
  allowedGithubOrgs: {
    label: "Allowed GitHub organizations",
    description:
      "Only members of these GitHub organizations can sign in. Leave empty to allow any.",
  },
  allowedOidcIssuers: {
    label: "Allowed OIDC issuers",
    description:
      "CI identity providers whose tokens can be exchanged for cache access. Leave empty to allow none.",
  },
  maxTokenTtlSeconds: {
    label: "Maximum token lifetime",
    description: "How long a cache token stays valid after it is issued.",
    ceiling: "maxTokenTtlSeconds",
    unit: "seconds",
  },
  developerCacheWrites: {
    label: "Developers can write to the cache",
    description: "Lets developer tokens upload artifacts. CI tokens are not affected.",
  },
  apiKeys: {
    label: "API keys",
    description:
      "“allowed” permits them, “warn” permits them with a warning, “disallowed” blocks them.",
  },
  maxApiKeyLifetimeDays: {
    label: "Maximum API key lifetime",
    description: "Longest an API key can stay valid.",
    ceiling: "maxApiKeyLifetimeDays",
    unit: "days",
  },
  retentionDays: {
    label: "Artifact retention",
    description: "Artifacts not used for this long are removed.",
    ceiling: "maxRetentionDays",
    unit: "days",
  },
  quotaBytes: {
    label: "Storage quota per project",
    description: "Default storage limit for each project, in bytes.",
    ceiling: "maxQuotaBytes",
    unit: "bytes",
  },
  requireArtifactSigning: {
    label: "Require artifact signing",
    description: "Reject artifacts that are not signed.",
  },
  requireBoundTokens: {
    label: "Require bound tokens",
    description: "Tokens only work for the workflow or device they were issued to.",
  },
  requirePasskeyForAdmins: {
    label: "Require passkeys for admins",
    description:
      "Admins must sign in with a passkey. Enabling this requires a fresh passkey check.",
  },
  oidcWriteWorkflowRefs: {
    label: "Workflow refs allowed to write",
    description: "Only these workflow refs can upload via OIDC. Leave empty to allow any ref.",
  },
  oidcWriteEnvironments: {
    label: "Environments allowed to write",
    description: "Only these CI environments can upload via OIDC. Leave empty to allow any.",
  },
};

const label = (name: string) => POLICY_FIELDS[name]?.label ?? fallbackLabel(name);

const ceilingText = (name: string, ceilings: Policy) => {
  const field = POLICY_FIELDS[name];
  const value = field?.ceiling ? ceilings[field.ceiling] : undefined;
  return value === undefined
    ? undefined
    : field?.unit === "bytes"
      ? `Maximum: ${formatBytes(Number(value))}`
      : `Maximum: ${String(value)}${field?.unit ? ` ${field.unit}` : ""}`;
};

function PolicyForm({
  initial,
  ceilings,
}: {
  readonly initial: Policy;
  readonly ceilings: Policy;
}) {
  const [policy, setPolicy] = useState<Policy>({
    developerCacheWrites: false,
    oidcWriteWorkflowRefs: [],
    oidcWriteEnvironments: [],
    ...initial,
  });
  const [saved, setSaved] = useState(false);
  const action = useAction();
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          const result = await saveInstancePolicy(
            Object.fromEntries(
              Object.entries(policy).map(([name, value]) => [
                name,
                Array.isArray(value) ? value.map((line) => line.trim()).filter(Boolean) : value,
              ]),
            ) as typeof policy,
          );
          setPolicy(result.policy);
          setSaved(true);
        });
      }}
    >
      <FieldGroup>
        {Object.entries(policy).map(([name, value]) => (
          <Field key={name} orientation={typeof value === "boolean" ? "horizontal" : "vertical"}>
            {typeof value === "boolean" ? (
              <>
                <Checkbox
                  id={`instance-${name}`}
                  aria-describedby={`instance-${name}-hint`}
                  checked={value}
                  onCheckedChange={(checked) => {
                    setPolicy({ ...policy, [name]: checked === true });
                    setSaved(false);
                  }}
                />
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor={`instance-${name}`}>{label(name)}</FieldLabel>
                  <FieldDescription id={`instance-${name}-hint`}>
                    {POLICY_FIELDS[name]?.description ?? "No description available."}
                  </FieldDescription>
                </div>
              </>
            ) : (
              <>
                <FieldLabel htmlFor={`instance-${name}`}>{label(name)}</FieldLabel>
                {Array.isArray(value) ? (
                  <Textarea
                    id={`instance-${name}`}
                    rows={3}
                    aria-describedby={`instance-${name}-hint`}
                    value={value.join("\n")}
                    onChange={(e) => {
                      setPolicy({ ...policy, [name]: e.target.value.split("\n") });
                      setSaved(false);
                    }}
                  />
                ) : name === "apiKeys" || name === "orgCreation" ? (
                  <NativeSelect
                    id={`instance-${name}`}
                    aria-describedby={`instance-${name}-hint`}
                    value={String(value)}
                    onChange={(e) => setPolicy({ ...policy, [name]: e.target.value })}
                  >
                    {(name === "apiKeys"
                      ? ["allowed", "warn", "disallowed"]
                      : ["anyone", "admins"]
                    ).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <Input
                    id={`instance-${name}`}
                    aria-describedby={`instance-${name}-hint`}
                    type={typeof value === "number" ? "number" : "text"}
                    min={typeof value === "number" ? 1 : undefined}
                    value={String(value ?? "")}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        [name]: typeof value === "number" ? Number(e.target.value) : e.target.value,
                      })
                    }
                  />
                )}
                <FieldDescription id={`instance-${name}-hint`}>
                  {POLICY_FIELDS[name]?.description ?? "No description available."}
                  {Array.isArray(value) ? " One exact value per line." : ""}
                  {POLICY_FIELDS[name]?.unit === "bytes" && typeof value === "number"
                    ? ` Currently ${formatBytes(value)}.`
                    : ""}
                  {ceilingText(name, ceilings) ? ` ${ceilingText(name, ceilings)}.` : ""}
                </FieldDescription>
              </>
            )}
          </Field>
        ))}
      </FieldGroup>
      <p className="text-xs text-muted-foreground">
        The server clamps settings to deployment ceilings. Enabling passkey enforcement requires a
        fresh passkey check.
      </p>
      {action.error === undefined ? null : <ErrorState error={action.error} />}
      <div className="flex items-center gap-3">
        <Button disabled={action.busy}>Save policy</Button>
        <span role="status" className="text-xs">
          {saved ? "Saved." : ""}
        </span>
      </div>
    </form>
  );
}

function InstanceSettings() {
  const resource = useResource("instance-policy", instancePolicy);
  const action = useAction();
  const session = authClient.useSession();
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Administrator passkeys</CardTitle>
          <CardDescription>
            Enroll a passkey after a fresh GitHub sign-in. Verify it before privileged operations
            when enforcement is enabled. Fresh proof lasts five minutes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  const result = await authClient.passkey.addPasskey();
                  if (result.error) throw new Error(result.error.message);
                })
              }
            >
              Enroll passkey
            </Button>
            <Button
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  const result = await authClient.signIn.passkey();
                  if (result.error) throw new Error(result.error.message);
                  await session.refetch();
                })
              }
            >
              Verify passkey
            </Button>
          </div>
          {action.error === undefined ? null : <ErrorState error={action.error} />}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Instance policy</CardTitle>
          <CardDescription>
            Global ceilings and security requirements. Organization policies may tighten them.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {resource.status === "error" ? (
            <ErrorState error={resource.error} onRetry={resource.reload} />
          ) : !resource.data ? (
            <LoadingRows />
          ) : (
            <PolicyForm initial={resource.data.policy} ceilings={resource.data.ceilings} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const userActions = {
  ban: { title: "Ban", confirm: "Ban user" },
  unban: { title: "Restore", confirm: "Restore user" },
  sessions: { title: "Revoke sessions for", confirm: "Revoke sessions" },
} as const;

function Organizations({ readOnly }: { readonly readOnly: boolean }) {
  const resource = useResource("instance-orgs", instanceOrgs);
  const [selected, setSelected] = useState<InstanceOrg>();
  const [reason, setReason] = useState("");
  const [reasonTouched, setReasonTouched] = useState(false);
  const [minutes, setMinutes] = useState("5");
  const duration = Number(minutes);
  const validDuration =
    minutes.trim() !== "" && Number.isInteger(duration) && duration >= 1 && duration <= 15;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Organizations</CardTitle>
        <CardDescription>
          Live organization state and reconciled storage. Elevated access requires a reason, expires
          within 15 minutes, and is audited.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {resource.status === "error" ? (
          <ErrorState error={resource.error} onRetry={resource.reload} />
        ) : !resource.data ? (
          <LoadingRows />
        ) : (
          <Table aria-label="Organizations">
            <TableHeader>
              <TableRow>
                <TableHead>Organization</TableHead>
                <TableHead>Health</TableHead>
                <TableHead>Projects</TableHead>
                <TableHead>Storage</TableHead>
                <TableHead>Last cache activity</TableHead>
                <TableHead>Access</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {resource.data.map((org) => (
                <TableRow key={org.id}>
                  <TableCell>
                    {org.name}
                    <p className="font-mono text-xs text-muted-foreground">{org.slug}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{org.archivedAt ? "Archived" : "Active"}</Badge>
                  </TableCell>
                  <TableCell>{org.projects}</TableCell>
                  <TableCell>{formatBytes(org.storageBytes)}</TableCell>
                  <TableCell>
                    {org.lastSeenAt
                      ? formatDate(new Date(org.lastSeenAt).toISOString())
                      : "No traffic"}
                  </TableCell>
                  <TableCell>
                    {!readOnly ? (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Enter organization ${org.name}`}
                        onClick={() => {
                          setSelected(org);
                          setReason("");
                          setReasonTouched(false);
                          setMinutes("5");
                        }}
                      >
                        Enter organization
                      </Button>
                    ) : (
                      "Auditor"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <ConfirmDialog
        open={selected !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        title={`Enter ${selected?.name ?? "organization"}?`}
        description="This grants temporary administrative access for the signed-in session. Every action remains subject to live server authorization."
        confirmLabel="Enter organization"
        disabled={reason.trim() === "" || !validDuration}
        onConfirm={async () => {
          if (!selected) return;
          await elevate(selected.id, reason.trim(), duration * 60);
          navigate(`/orgs/${encodeURIComponent(selected.slug)}/projects`);
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="elevation-reason">Reason</FieldLabel>
            <Textarea
              id="elevation-reason"
              required
              maxLength={1000}
              aria-invalid={reasonTouched && reason.trim() === ""}
              aria-describedby="elevation-reason-hint"
              value={reason}
              onBlur={() => setReasonTouched(true)}
              onChange={(e) => setReason(e.target.value)}
            />
            <FieldDescription id="elevation-reason-hint">
              Required. Recorded in the audit log.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="elevation-minutes">Duration (minutes)</FieldLabel>
            <Input
              id="elevation-minutes"
              type="number"
              min={1}
              max={15}
              step={1}
              required
              aria-invalid={!validDuration}
              aria-describedby={validDuration ? undefined : "elevation-minutes-error"}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
            {validDuration ? null : (
              <p id="elevation-minutes-error" className="text-sm text-destructive">
                Enter a whole number from 1 to 15.
              </p>
            )}
          </Field>
        </FieldGroup>
      </ConfirmDialog>
    </Card>
  );
}

function Users() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const resource = useResource(`instance-users:${query}:${offset}`, (signal) =>
    listInstanceUsers(query, offset, signal),
  );
  const [selected, setSelected] = useState<{
    user: InstanceUser;
    action: "ban" | "unban" | "sessions";
  }>();
  const [reason, setReason] = useState("");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Users</CardTitle>
        <CardDescription>
          Banning prevents access and revokes sessions until an administrator restores the user.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setOffset(0);
            setQuery(search.trim());
          }}
        >
          <Input
            aria-label="Search user emails"
            placeholder="Search by email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button>Search</Button>
        </form>
        {resource.status === "error" ? (
          <ErrorState error={resource.error} onRetry={resource.reload} />
        ) : !resource.data ? (
          <LoadingRows />
        ) : (
          <>
            <Table aria-label="Users">
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {resource.data.users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell>
                      {user.name}
                      <p className="text-xs text-muted-foreground">{user.email}</p>
                    </TableCell>
                    <TableCell>{user.role}</TableCell>
                    <TableCell>{user.banned ? user.banReason || "Banned" : "Active"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {user.banned ? (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Restore ${user.name}`}
                            onClick={() => setSelected({ user, action: "unban" })}
                          >
                            Restore
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Ban ${user.name}`}
                              onClick={() => {
                                setReason("");
                                setSelected({ user, action: "ban" });
                              }}
                            >
                              Ban
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Revoke sessions for ${user.name}`}
                              onClick={() => setSelected({ user, action: "sessions" })}
                            >
                              Revoke sessions
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => setOffset((value) => Math.max(0, value - 50))}
              >
                Previous
              </Button>
              <p className="text-xs">{resource.data.total} users</p>
              <Button
                variant="outline"
                disabled={offset + 50 >= resource.data.total}
                onClick={() => setOffset((value) => value + 50)}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={selected !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        title={`${selected ? userActions[selected.action].title : "Manage"} ${selected?.user.name ?? "user"}?`}
        description="This affects access across the entire instance. The server protects the last active owner and checks your live role."
        confirmLabel={selected ? userActions[selected.action].confirm : "Confirm"}
        destructive={selected?.action !== "unban"}
        onConfirm={async () => {
          if (!selected) return;
          if (selected.action === "unban") await unbanUser(selected.user.id);
          else if (selected.action === "sessions") await revokeSessions(selected.user.id);
          else {
            if (!reason.trim()) throw new Error("Enter a reason.");
            await banUser(selected.user.id, reason.trim());
          }
          resource.reload();
        }}
      >
        {selected?.action === "ban" ? (
          <Field>
            <FieldLabel htmlFor="user-ban-reason">Reason</FieldLabel>
            <Textarea
              id="user-ban-reason"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}

export function InstancePage() {
  const session = authClient.useSession();
  const readOnly = session.data?.user.role === "auditor";
  const [tab, setTab] = useState("organizations");
  return (
    <>
      <PageHeader
        eyebrow="Instance"
        title="Administration"
        description="Instance roles govern this console. Organization membership is separate; access to another organization requires explicit, timed elevation."
        actions={
          <div className="flex gap-2">
            <Button
              variant="outline"
              render={<a href={href("/instance/audit")} />}
              nativeButton={false}
            >
              Global audit
            </Button>
            <Button
              variant="outline"
              render={<a href={href("/instance/analytics")} />}
              nativeButton={false}
            >
              Global analytics
            </Button>
          </div>
        }
      />
      <Tabs className="gap-8" value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList aria-label="Instance sections">
          <TabsTrigger value="organizations">Organizations</TabsTrigger>
          {!readOnly ? (
            <>
              <TabsTrigger value="users">Users</TabsTrigger>
              <TabsTrigger value="policy">Policy and passkeys</TabsTrigger>
            </>
          ) : null}
        </TabsList>
        <TabsContent value="organizations">
          <Organizations readOnly={readOnly} />
        </TabsContent>
        {!readOnly ? (
          <>
            <TabsContent value="users">
              <Users />
            </TabsContent>
            <TabsContent value="policy">
              <InstanceSettings />
            </TabsContent>
          </>
        ) : null}
      </Tabs>
    </>
  );
}
