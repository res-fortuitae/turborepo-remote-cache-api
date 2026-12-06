import { CapabilityReport } from "@repo/shared";
import { Badge } from "@repo/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@repo/ui/components/card";
import { ErrorState, LoadingRows, PageHeader } from "../components/common.tsx";
import { api } from "../lib/api.ts";
import { useResource } from "../lib/use-resource.ts";

const capabilityKeys = ["emailSending", "analytics", "auditHistory", "directUploads"] as const;

const labels = {
  emailSending: "Transactional email",
  analytics: "Analytics history",
  auditHistory: "Audit history",
  directUploads: "Uploads over 100 MB",
} as const;

export function CapabilitiesPage() {
  const capabilities = useResource("instance-capabilities", (signal) =>
    api("/api/instance/capabilities", { schema: CapabilityReport, signal }),
  );
  const report = capabilities.data;

  return (
    <section id="capabilities" className="flex flex-col gap-6">
      <PageHeader
        title="Instance capabilities"
        description="See what this instance supports, the fallback in use, and what an upgrade would unlock."
      />
      {capabilities.status === "loading" && !report && <LoadingRows rows={4} />}
      {capabilities.status === "error" && (
        <ErrorState error={capabilities.error} onRetry={capabilities.reload} />
      )}
      {report && (
        <>
          <div className="flex flex-wrap gap-2" aria-label="Detected plans">
            <Badge variant="outline">Workers: {report.workersPlan}</Badge>
            <Badge variant="outline">Zone: {report.zonePlan}</Badge>
            <Badge variant="secondary">Analytics: {report.analyticsMode}</Badge>
          </div>
          {report.warnings.map((warning) => (
            <p key={warning} role="status" className="text-sm text-muted-foreground">
              {warning}
            </p>
          ))}
          <div className="grid gap-4 sm:grid-cols-2">
            {capabilityKeys.map((key) => {
              const feature = report[key];

              return (
                <Card key={key}>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-3">
                      <CardTitle>{labels[key]}</CardTitle>
                      <Badge variant={feature.enabled ? "default" : "secondary"}>
                        {feature.enabled ? "On" : "Fallback"}
                      </Badge>
                    </div>
                    <CardDescription>{feature.reason}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    <div>
                      <h2 className="text-xs font-medium">Fallback</h2>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        {feature.fallback}
                      </p>
                    </div>
                    <div>
                      <h2 className="text-xs font-medium">What unlocks more</h2>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        {feature.upgrade}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            Audit hot window: {report.auditRetentionDays} days. Unexported events remain in D1.
            Changes to your plan or feature settings take effect after redeploying.
          </p>
        </>
      )}
    </section>
  );
}
