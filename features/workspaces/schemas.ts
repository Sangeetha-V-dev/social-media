import { z } from "zod";

import { timeZoneSchema, workspaceSlugSchema } from "@/lib/validations/common";

/**
 * Zod schemas of the workspaces feature. Pure and client-safe; the Server Actions always
 * validate with them again.
 */

/** Same rule as the `workspaces.name` constraint: 2 to 80 characters after trimming. */
export const workspaceNameSchema = z
  .string("Enter a workspace name")
  .trim()
  .min(2, "Use at least 2 characters")
  .max(80, "Use at most 80 characters");

export const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  /** Optional: when missing or empty the server suggests one from the name. */
  slug: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    workspaceSlugSchema.optional(),
  ),
  timezone: timeZoneSchema,
});

export const updateWorkspaceSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  name: workspaceNameSchema,
  timezone: timeZoneSchema,
  approvalRequired: z.boolean("Choose on or off"),
  /**
   * Storage path of an already uploaded logo, or null to remove it. Left out = unchanged.
   * The action also checks that the path is inside the folder of the workspace.
   */
  logoPath: z
    .string()
    .max(300, "Path is too long")
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Invalid file path")
    .refine((value) => !value.includes(".."), "Invalid file path")
    .nullable()
    .optional(),
});

export const deleteWorkspaceSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  /** The workspace name, typed by the owner to confirm. Compared on the server. */
  confirmName: z.string("Type the workspace name to confirm").max(200),
});

export type CreateWorkspaceInput = z.input<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.input<typeof updateWorkspaceSchema>;
export type DeleteWorkspaceInput = z.input<typeof deleteWorkspaceSchema>;
