import { z } from "zod";

export const permissions = z
  .object({
    project: z.array(z.string().min(1)).length(1),
    cache: z.enum(["read", "write"]).array().default(["read"]),
  })
  .strict()
  .refine(
    (p) =>
      (p.cache.length === 1 && p.cache[0] === "read") ||
      (p.cache.length === 2 && new Set(p.cache).size === 2),
    "Scope must be read or read and write",
  );
export const createInput = z
  .object({
    organizationId: z.string().min(1),
    name: z.string().min(1).max(100),
    permissions,
    expiresIn: z.number().int().positive().optional(),
  })
  .strict();
export const revokeInput = z
  .object({ keyId: z.string().min(1), emergency: z.boolean().default(false) })
  .strict();
