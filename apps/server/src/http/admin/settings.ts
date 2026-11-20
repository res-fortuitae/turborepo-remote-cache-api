import { Api } from "@repo/api-spec";
import type * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";
import { apiHandler, orUnavailable } from "../api-errors.ts";
import { anomalyReport } from "./anomalies.ts";
import { signingStatus } from "./artifact-signing.ts";
import { confirmPurge, getPurge, startPurge } from "./purge.ts";
import { quotaReport } from "./quotas.ts";

/**
 * Project and org settings: quotas, anomaly containment, artifact signing and
 * purges, each served with its own area's layer. Every handler checks the
 * session (and, for changes, the Origin and passkey proof) itself.
 */
export const projectSettingsGroup = <QO, QE, QR, AO, AE, AR, SO, SE, SR, PO, PE, PR>(layers: {
  readonly quotas: Layer.Layer<QO, QE, QR>;
  readonly anomalies: Layer.Layer<AO, AE, AR>;
  readonly signing: Layer.Layer<SO, SE, SR>;
  readonly purges: Layer.Layer<PO, PE, PR>;
}) =>
  HttpApiBuilder.group(Api, "projectSettings", (handlers) => {
    const quotas = apiHandler(layers.quotas, orUnavailable("Quota settings unavailable"));
    const anomalies = apiHandler(layers.anomalies, orUnavailable("Anomaly settings unavailable"));
    const signing = apiHandler(layers.signing, orUnavailable("Signing settings unavailable"));
    const purges = apiHandler(layers.purges, orUnavailable("Purge unavailable"));

    return handlers
      .handle("projectQuotas", ({ request, params }) =>
        quotas(quotaReport(request, { kind: "project", id: params.id })),
      )
      .handle("configureProjectQuotas", ({ request, params, payload }) =>
        quotas(quotaReport(request, { kind: "project", id: params.id }, payload)),
      )
      .handle("orgQuotas", ({ request, params }) =>
        quotas(quotaReport(request, { kind: "org", id: params.id })),
      )
      .handle("configureOrgQuotas", ({ request, params, payload }) =>
        quotas(quotaReport(request, { kind: "org", id: params.id }, payload)),
      )
      .handle("anomalySettings", ({ request, params }) =>
        anomalies(anomalyReport(request, params.id)),
      )
      .handle("updateAnomalySettings", ({ request, params, payload }) =>
        anomalies(anomalyReport(request, params.id, payload)),
      )
      .handle("artifactSigning", ({ request, params }) =>
        signing(signingStatus(request, params.id)),
      )
      .handle("updateArtifactSigning", ({ request, params, payload }) =>
        signing(signingStatus(request, params.id, payload)),
      )
      .handle("rotateArtifactSigning", ({ request, params }) =>
        signing(signingStatus(request, params.id, "rotate")),
      )
      .handle("startPurge", ({ request, params, payload }) =>
        purges(startPurge(request, params.id, payload)),
      )
      .handle("purge", ({ request, params }) => purges(getPurge(request, params.id, params.jobId)))
      .handle("confirmPurge", ({ request, params }) =>
        purges(confirmPurge(request, params.id, params.jobId)),
      );
  });
