import { Api } from "@repo/api-spec";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

type Handler<R> = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, R>;

/**
 * Project and org settings: quotas, anomaly containment, artifact signing and
 * purges. Each area's handler reads the request itself (session, Origin,
 * passkey proof, body) and builds its own responses.
 */
export const projectSettingsGroup = <QR, AR, SR, PR>(handlers: {
  readonly quotas: Handler<QR>;
  readonly anomalies: Handler<AR>;
  readonly signing: Handler<SR>;
  readonly purges: Handler<PR>;
}) => {
  // Each handler answers its own failures; what is left is a serialization defect.
  const quotas = () => Effect.orDie(handlers.quotas);
  const anomalies = () => Effect.orDie(handlers.anomalies);
  const signing = () => Effect.orDie(handlers.signing);
  const purges = () => Effect.orDie(handlers.purges);

  return HttpApiBuilder.group(Api, "projectSettings", (group) =>
    group
      .handleRaw("projectQuotas", quotas)
      .handleRaw("configureProjectQuotas", quotas)
      .handleRaw("orgQuotas", quotas)
      .handleRaw("configureOrgQuotas", quotas)
      .handleRaw("anomalySettings", anomalies)
      .handleRaw("updateAnomalySettings", anomalies)
      .handleRaw("artifactSigning", signing)
      .handleRaw("updateArtifactSigning", signing)
      .handleRaw("rotateArtifactSigning", signing)
      .handleRaw("startPurge", purges)
      .handleRaw("purge", purges)
      .handleRaw("confirmPurge", purges),
  );
};
