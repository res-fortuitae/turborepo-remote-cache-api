import type { SessionPrincipal } from "@repo/authz";

export interface ProjectActor extends SessionPrincipal {
  readonly display: string;
  readonly requestId: string;
  readonly ip: string;
  readonly userAgent: string;
}
