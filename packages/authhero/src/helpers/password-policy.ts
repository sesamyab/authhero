import bcryptjs from "bcryptjs";
import { Bindings } from "../types";
import { toPlainLatin } from "../utils/plain-latin";

// Error codes that can be used with i18next translations
export const PASSWORD_ERROR_CODES = {
  TOO_SHORT: "password_too_short",
  MISSING_LOWERCASE: "password_missing_lowercase",
  MISSING_UPPERCASE: "password_missing_uppercase",
  MISSING_NUMBER: "password_missing_number",
  MISSING_SPECIAL: "password_missing_special",
  REUSED: "password_reused",
  CONTAINS_PERSONAL_INFO: "password_contains_personal_info",
  CONTAINS_FORBIDDEN_WORD: "password_contains_forbidden_word",
} as const;

export interface PasswordValidationError {
  code: string;
  message: string;
  params?: Record<string, string | number>;
}

export class PasswordPolicyError extends Error {
  code: string;
  params?: Record<string, string | number>;

  constructor(
    code: string,
    message: string,
    params?: Record<string, string | number>,
  ) {
    super(message);
    this.code = code;
    this.params = params;
    this.name = "PasswordPolicyError";
  }
}

export interface PasswordPolicy {
  passwordPolicy?: string;
  password_complexity_options?: { min_length?: number };
  password_history?: { enable?: boolean; size?: number };
  password_no_personal_info?: { enable?: boolean };
  password_dictionary?: { enable?: boolean; dictionary?: string[] };
}

/** The profile fields `password_no_personal_info` looks at. */
export interface PasswordUserData {
  email?: string | null;
  username?: string | null;
  name?: string | null;
  given_name?: string | null;
  family_name?: string | null;
  nickname?: string | null;
  user_metadata?: unknown;
}

export interface PasswordValidationOptions {
  tenantId: string;
  userId: string;
  newPassword: string;
  /**
   * Profile data the password is compared with (`password_no_personal_info`):
   * the account's and, when it is linked, also its primary account's.
   */
  userData?: PasswordUserData | PasswordUserData[];
  data: Bindings["data"];
}

// `name`, `first` and `last` are the keys Auth0 documents; the others are
// common spellings of the same fields.
const NAME_METADATA_KEYS = [
  "name",
  "first",
  "last",
  "given_name",
  "family_name",
  "first_name",
  "last_name",
];

// Shorter values ("Li", "Bo", an initial) are part of too many passwords.
const MIN_PERSONAL_TERM_LENGTH = 3;
// Terms from this length are refused anywhere in the password. Shorter ones
// only as a word of their own, so "Per" refuses "Per2024!" but not "Super24!".
const MIN_PERSONAL_SUBSTRING_LENGTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The values, and the words in them, that a password may not contain. Of an
 * email address, also one stored as the name or username, only the part
 * before the `@` counts.
 */
function getPersonalTerms(userData: PasswordUserData): Set<string> {
  const metadata = isRecord(userData.user_metadata)
    ? userData.user_metadata
    : {};
  const values: unknown[] = [
    userData.email,
    userData.username,
    userData.name,
    userData.given_name,
    userData.family_name,
    userData.nickname,
    ...NAME_METADATA_KEYS.map((key) => metadata[key]),
  ];

  const terms = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = toPlainLatin(value.split("@")[0] ?? "").trim();
    terms.add(text);
    for (const word of text.split(/[^\p{L}\p{M}\p{N}]+/u)) {
      // A number on its own ("jane.123") says too little about the user.
      if (/\p{L}/u.test(word)) terms.add(word);
    }
  }
  return terms;
}

/** Whether `term` is in `text` with no other letter next to it. */
function containsWord(text: string, term: string): boolean {
  const escaped = term.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}])${escaped}(?![\\p{L}\\p{M}])`,
    "u",
  ).test(text);
}

function containsPersonalInfo(
  password: string,
  userData: PasswordUserData,
): boolean {
  const folded = toPlainLatin(password);
  for (const term of getPersonalTerms(userData)) {
    // Characters, not UTF-16 units: some letters take two of those.
    const length = [...term].length;
    if (length < MIN_PERSONAL_TERM_LENGTH) continue;
    if (
      length < MIN_PERSONAL_SUBSTRING_LENGTH
        ? containsWord(folded, term)
        : folded.includes(term)
    ) {
      return true;
    }
  }
  return false;
}

export async function validatePasswordPolicy(
  policy: PasswordPolicy,
  options: PasswordValidationOptions,
): Promise<void> {
  const { newPassword, userData, data, tenantId, userId } = options;

  // Check if policy is empty - apply sensible defaults
  const hasAnyPolicySetting =
    policy.passwordPolicy !== undefined ||
    policy.password_complexity_options !== undefined ||
    policy.password_history !== undefined ||
    policy.password_no_personal_info !== undefined ||
    policy.password_dictionary !== undefined;

  // If no policy settings exist, apply sensible defaults
  const effectivePasswordPolicy = hasAnyPolicySetting
    ? policy.passwordPolicy
    : "good";
  const effectiveMinLength = hasAnyPolicySetting
    ? policy.password_complexity_options?.min_length
    : 8;

  // Min length
  if (effectiveMinLength && newPassword.length < effectiveMinLength) {
    throw new PasswordPolicyError(
      PASSWORD_ERROR_CODES.TOO_SHORT,
      `Password must be at least ${effectiveMinLength} characters`,
      { minLength: effectiveMinLength },
    );
  }

  // Strength - check individual requirements and throw specific error for first missing one
  if (effectivePasswordPolicy && effectivePasswordPolicy !== "none") {
    if (effectivePasswordPolicy === "good") {
      if (!/[a-z]/.test(newPassword)) {
        throw new PasswordPolicyError(
          PASSWORD_ERROR_CODES.MISSING_LOWERCASE,
          "Password must contain at least one lowercase letter",
        );
      }
      if (!/[A-Z]/.test(newPassword)) {
        throw new PasswordPolicyError(
          PASSWORD_ERROR_CODES.MISSING_UPPERCASE,
          "Password must contain at least one uppercase letter",
        );
      }
      if (!/\d/.test(newPassword)) {
        throw new PasswordPolicyError(
          PASSWORD_ERROR_CODES.MISSING_NUMBER,
          "Password must contain at least one number",
        );
      }
      if (!/[^A-Za-z0-9]/.test(newPassword)) {
        throw new PasswordPolicyError(
          PASSWORD_ERROR_CODES.MISSING_SPECIAL,
          "Password must contain at least one special character",
        );
      }
    }
  }

  // History
  if (policy.password_history?.enable) {
    const limit = policy.password_history.size || 5;
    const historical = await data.passwords.list(tenantId, userId, limit);
    for (const p of historical) {
      if (await bcryptjs.compare(newPassword, p.password)) {
        throw new PasswordPolicyError(
          PASSWORD_ERROR_CODES.REUSED,
          "Password was used recently and cannot be reused",
          { historySize: limit },
        );
      }
    }
  }

  // Personal info
  if (policy.password_no_personal_info?.enable && userData) {
    const profiles = Array.isArray(userData) ? userData : [userData];
    if (
      profiles.some((profile) => containsPersonalInfo(newPassword, profile))
    ) {
      throw new PasswordPolicyError(
        PASSWORD_ERROR_CODES.CONTAINS_PERSONAL_INFO,
        "Password cannot contain personal information like your name or email",
      );
    }
  }

  // Dictionary
  if (
    policy.password_dictionary?.enable &&
    policy.password_dictionary.dictionary
  ) {
    if (
      policy.password_dictionary.dictionary.some((word) =>
        newPassword.toLowerCase().includes(word.toLowerCase()),
      )
    ) {
      throw new PasswordPolicyError(
        PASSWORD_ERROR_CODES.CONTAINS_FORBIDDEN_WORD,
        "Password contains a forbidden word",
      );
    }
  }
}

export async function getPasswordPolicy(
  data: Bindings["data"],
  tenantId: string,
  connectionName: string,
): Promise<PasswordPolicy> {
  // Look up connection by name since user.connection stores the name, not the ID
  const { connections } = await data.connections.list(tenantId, {
    page: 0,
    per_page: 100,
  });
  const connection = connections.find((c) => c.name === connectionName);
  return (connection?.options as PasswordPolicy) || {};
}

/**
 * Hash a password using bcrypt with a cost factor of 10
 */
export async function hashPassword(
  password: string,
): Promise<{ hash: string; algorithm: "bcrypt" }> {
  const hash = await bcryptjs.hash(password, 10);
  return { hash, algorithm: "bcrypt" };
}
