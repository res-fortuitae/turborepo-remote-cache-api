import { AnalyticsQueryLive } from "@repo/analytics";
import { AuditReaderLive } from "@repo/audit";
import { ProjectRepoLive } from "@repo/db";
import * as Layer from "effect/Layer";
import type { ServerLayers } from "../layers/index.ts";
import { analyticsGroup } from "./analytics/analytics.ts";
import { auditGroup } from "./audit/audit.ts";
import { developerTokensGroup } from "./tokens/developer-tokens.ts";
import { jwksRoute, oidcRoutes } from "./tokens/oidc.ts";

/** Each `ServerApi` group, given the domain layers its handlers use. */
export const apiGroups = (layers: ServerLayers) =>
  Layer.mergeAll(
    auditGroup(
      Layer.mergeAll(
        layers.authLayer,
        layers.authorizationLayer,
        layers.auditLayer,
        AuditReaderLive.pipe(Layer.provide(layers.historyLayer)),
      ).pipe(Layer.provide(layers.databaseLayer)),
    ),
    analyticsGroup(
      Layer.mergeAll(
        layers.authLayer,
        layers.authorizationLayer,
        ProjectRepoLive,
        AnalyticsQueryLive,
        layers.drilldownLayer,
      ).pipe(Layer.provide(layers.databaseLayer)),
    ),
    oidcRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer).group,
    developerTokensGroup(layers.developerTokensLayer),
  );

/** Effect HTTP routes outside the API contract. */
export const extraRoutes = (layers: ServerLayers) =>
  Layer.mergeAll(
    jwksRoute(layers.verifierLayer),
    oidcRoutes(layers.oidcExchangeLayer, layers.rateLimitLayer).alias,
  );
