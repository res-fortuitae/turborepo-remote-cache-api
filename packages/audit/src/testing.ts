import * as Layer from "effect/Layer";
import { AuditLogLive } from "./audit-log/live.ts";
import { AuditSinkTest } from "./audit-log/sink.ts";

/**
 * `AuditLogLive` writing to the provided `Database`, with an in-memory sink.
 * Read exported events from `AuditSinkMemory` after `drainOutbox`.
 */
export const AuditLogTest = AuditLogLive.pipe(Layer.provideMerge(AuditSinkTest));
