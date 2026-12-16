/**
 * Field checks for the tenant settings form, in the shape ra-core's
 * `validate` takes: `undefined` when the value is fine (or empty: these
 * fields are optional), a message otherwise. The server still decides.
 */

type Validator = (
  value: unknown,
  allValues?: Record<string, unknown>,
) => string | undefined;

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "";

export const validateEmail: Validator = (value) => {
  if (isEmpty(value)) return undefined;
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    ? undefined
    : "Enter a valid email address";
};

export const validateUrl: Validator = (value) => {
  if (isEmpty(value)) return undefined;
  if (typeof value !== "string") return "Enter a URL";
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? undefined
      : "Use an http or https URL";
  } catch {
    return "Enter a full URL, starting with https://";
  }
};

export const validatePositiveHours: Validator = (value) => {
  if (isEmpty(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? undefined : "Must be more than 0";
};

function readPath(values: Record<string, unknown> | undefined, key: string) {
  const n = Number(values?.[key]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * An idle timeout longer than the absolute lifetime never takes effect;
 * `absoluteKey` names the lifetime it is compared with.
 */
export function validateIdleWithin(absoluteKey: string): Validator {
  return (value, allValues) => {
    const positive = validatePositiveHours(value);
    if (positive) return positive;
    if (isEmpty(value)) return undefined;
    const absolute = readPath(allValues, absoluteKey);
    return absolute !== undefined && Number(value) > absolute
      ? "Cannot be longer than the session lifetime"
      : undefined;
  };
}

/** A BCP 47 tag such as `en`, `sv` or `pt-BR`. */
export const validateLocale: Validator = (value) => {
  if (isEmpty(value)) return undefined;
  return typeof value === "string" &&
    /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value)
    ? undefined
    : "Use a language tag such as en, sv or pt-BR";
};

/**
 * Applies an item validator to every entry of a list input, naming the first
 * entry that fails: `"English": Use a language tag such as en, sv or pt-BR`.
 */
export const eachItem =
  (validate: Validator): Validator =>
  (value, allValues) => {
    if (!Array.isArray(value)) return undefined;
    for (const item of value) {
      const error = validate(item, allValues);
      if (error) return `"${String(item)}": ${error}`;
    }
    return undefined;
  };
