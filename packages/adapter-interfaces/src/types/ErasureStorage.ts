import { z } from "@hono/zod-openapi";

// Rows of the key and erasure storage. They are internal to AuthHero: they are
// not part of any Management API response and not part of a tenant export.

// UTC with exactly three decimals, as from toISOString(). Timestamps are compared
// as text, which is only chronological when they all have the same form.
const isoTimestampSchema = z.string().datetime({ precision: 3 });

// Not a user_id: a user_id can contain an email address or an id from another
// provider, and a tombstone is kept for good.
const subjectIdSchema = z
  .string()
  .regex(/^sub_[A-Za-z0-9_-]{1,60}$/, "Must be an opaque subject id");

// Random, so a key that is made after a restore never passes for a lost one.
const keyIdSchema = z
  .string()
  .regex(/^key_[A-Za-z0-9_-]{1,60}$/, "Must be an opaque key id");

const opaqueIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{1,128}$/, "Must be an opaque id");

/** Short code such as `live_purge` or `d1_timeout`. Never free text. */
const codeSchema = z
  .string()
  .regex(/^[a-z0-9_.:-]{1,64}$/, "Must be a short lowercase code");

/** Counter that only ever goes up. */
const generationSchema = z.number().int().positive();

/**
 * Whether a value is no longer than a bare 256-bit key in hex or base64. A
 * wrapped key is longer, since wrapping adds at least an integrity check.
 */
function fitsBareKey(value: string): boolean {
  return (
    /^[0-9a-fA-F]{1,64}$/.test(value) || /^[A-Za-z0-9+/_-]{1,43}=?$/.test(value)
  );
}

export const tenantGenerationSchema = z.object({
  tenant_id: z.string(),
  /**
   * Copy of the traffic generation that is decided outside the database. A
   * protected write compares it, so a writer from before a restore is refused.
   */
  traffic_generation: generationSchema,
  updated_at: isoTimestampSchema,
});
export type TenantGeneration = z.infer<typeof tenantGenerationSchema>;

export const userSubjectStatusSchema = z.enum([
  "active",
  /** Reversible block. Keys and data are kept. */
  "quarantined",
  /** Permanent. `user_id` is cleared. */
  "erased",
]);
export type UserSubjectStatus = z.infer<typeof userSubjectStatusSchema>;

/**
 * One instance of an account. Someone who registers again after an erasure
 * gets a new subject, even with the same `user_id`.
 */
export const userSubjectSchema = z.object({
  subject_id: subjectIdSchema,
  /** The primary user. Absent once the subject is erased. */
  user_id: z.string().optional(),
  status: userSubjectStatusSchema,
  /** Raised to refuse protected writes that were approved earlier. */
  auth_generation: generationSchema,
  /** Raised when an identity is linked to or unlinked from the account. */
  link_revision: z.number().int().nonnegative(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
});
export type UserSubject = z.infer<typeof userSubjectSchema>;

/**
 * What `raiseGenerations` takes as `at_least`. Half of the largest safe number,
 * so that no later raise by one can get past it: the row couldn't be read then.
 */
export const raiseFloorSchema = generationSchema.max(2 ** 52);

/** The version that the first key of a subject and purpose gets. */
export const FIRST_USER_KEY_VERSION = 1;

export const userKeyInsertSchema = z.object({
  /**
   * Random id of this one key, chosen by whoever creates it. It is what sealed
   * values refer to. A version can't be: once a restore has lost a key, the next
   * one gets the same version again.
   */
  key_id: keyIdSchema,
  subject_id: subjectIdSchema,
  /** What the key protects, for example `audit`. */
  purpose: codeSchema,
  /** The data key, encrypted under the key named by `kek_id`. */
  wrapped_dek: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !fitsBareKey(value), {
      message: "Must be a wrapped key, not a bare one",
    }),
  kek_id: opaqueIdSchema,
});
export type UserKeyInsert = z.infer<typeof userKeyInsertSchema>;

export const userKeySchema = userKeyInsertSchema.extend({
  /** Order within a subject and purpose. The highest version is the active key. */
  key_version: z.number().int().positive(),
  created_at: isoTimestampSchema,
});
export type UserKey = z.infer<typeof userKeySchema>;

export const tombstoneKindSchema = z.enum([
  "user",
  "identity",
  "organization",
  "connection",
  "client",
]);
export type TombstoneKind = z.infer<typeof tombstoneKindSchema>;

/** Local copy of a permanent erasure decision in the external journal. */
export const tombstoneSchema = z
  .object({
    kind: tombstoneKindSchema,
    /** For `user` the subject id, never the user_id. */
    entity_id: opaqueIdSchema,
    operation_id: opaqueIdSchema,
    /** Position of the decision in the tenant's journal. */
    journal_seq: z.number().int().positive(),
    decided_at: isoTimestampSchema,
  })
  .refine(
    ({ kind, entity_id }) =>
      kind !== "user" || subjectIdSchema.safeParse(entity_id).success,
    { path: ["entity_id"], message: "Must be an opaque subject id" },
  );
export type Tombstone = z.infer<typeof tombstoneSchema>;

/** Work left by an erasure, and the receipt once it is done. */
export const erasureStepSchema = z.object({
  operation_id: opaqueIdSchema,
  step: codeSchema,
  done_at: isoTimestampSchema.optional(),
  /** Failed attempts. */
  attempts: z.number().int().nonnegative(),
  /** Absent once the step is done. */
  next_attempt_at: isoTimestampSchema.optional(),
  last_error_code: codeSchema.optional(),
});
export type ErasureStep = z.infer<typeof erasureStepSchema>;
