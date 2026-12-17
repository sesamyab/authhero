import type { Exporter } from "ra-core";

/**
 * Masking of secret values in the JSON the admin shows, copies and downloads,
 * and in its CSV exports, so a pasted record doesn't leak them. It only changes what is displayed: the
 * record itself and what the Management API returns are left as they are.
 */

export const SECRET_MASK = "••••••••";

/** Values shorter than this are masked completely. */
const MIN_LENGTH_FOR_PREFIX = 8;

/** Keys (in snake_case) whose value is a secret. */
const SECRET_KEYS = new Set([
  "secret",
  "password",
  "passwd",
  "pass",
  "pkcs7",
  "private_key",
  "api_key",
  "apikey",
  "token",
  "authorization",
  "cookie",
  "set_cookie",
  "connection_string",
  "client_assertion",
  "code_verifier",
  "login_ticket",
  // A Sumo Logic source address is itself the credential.
  "sumo_source_address",
]);

/** Catches `client_secret`, `smtp_pass`, `twilio_token` and the like. */
const SECRET_KEY_SUFFIXES = [
  "_secret",
  "_password",
  "_pass",
  "_token",
  "_private_key",
  "_secret_key",
  "_access_key",
  "_write_key",
  "_api_key",
  "_apikey",
  "_authorization",
  "_connection_string",
];

/** Objects where every value is secret unless its key is listed here. */
const SECRET_CONTAINERS: Record<string, ReadonlySet<string>> = {
  // Action and hook-code secrets: a list of `{ name, value }`, or a map.
  secrets: new Set(["name"]),
  custom_headers: new Set(["name", "header"]),
  http_custom_headers: new Set(["name", "header"]),
  // Provider credentials have free-form keys, so hide what isn't known to be
  // harmless.
  credentials: new Set([
    "id",
    "kid",
    "name",
    "credential_type",
    "alg",
    "algorithm",
    "thumbprint",
    "created_at",
    "updated_at",
    "expires_at",
    "domain",
    "region",
    "audience",
    "scope",
    "client_id",
    "tenant_id",
    "access_key_id",
    "from",
    "host",
    "port",
    "user",
    "username",
    "smtp_host",
    "smtp_port",
    "smtp_user",
  ]),
};

/** The private members of a JSON Web Key. */
const JWK_PRIVATE_KEYS = new Set(["d", "p", "q", "dp", "dq", "qi", "k", "oth"]);

/** `secretAccessKey`, `X-Api-Key` → `secret_access_key`, `x_api_key`. */
function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toLowerCase();
}

export function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return (
    SECRET_KEYS.has(normalized) ||
    SECRET_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

/** `"abcdefgh123"` → `"abcd••••••••"`. An empty string stays empty. */
export function maskSecretValue(value: string): string {
  if (value === "") return "";
  if (value.length < MIN_LENGTH_FOR_PREFIX) return SECRET_MASK;
  return `${value.slice(0, 4)}${SECRET_MASK}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Masks every string and number in `value`, keeping the `visible` keys. */
function maskAll(value: unknown, visible: ReadonlySet<string>): unknown {
  if (typeof value === "string") return maskSecretValue(value);
  if (typeof value === "number") return SECRET_MASK;
  if (Array.isArray(value)) return value.map((item) => maskAll(item, visible));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      visible.has(normalizeKey(key))
        ? maskSecrets(child)
        : maskAll(child, visible),
    ]),
  );
}

function maskEntry(key: string, value: unknown): unknown {
  const normalized = normalizeKey(key);
  const visible = Object.hasOwn(SECRET_CONTAINERS, normalized)
    ? SECRET_CONTAINERS[normalized]
    : undefined;

  if (visible) {
    // A map of secrets (`{ API_KEY: "…" }`) has no keys of its own to keep,
    // even when a secret happens to be called `name`.
    if (normalized === "secrets" && isPlainObject(value)) {
      return maskAll(value, new Set());
    }
    return maskAll(value, visible);
  }

  if (!isSecretKey(key)) return maskSecrets(value);

  // Objects under a secret-looking key are settings, not secrets (a client's
  // `refresh_token` rotation config, `authentication_methods.password`), so
  // only their own secret keys are masked. Booleans and null say nothing.
  if (typeof value === "string" || typeof value === "number") {
    return maskAll(value, new Set());
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskEntry(key, item));
  }
  return maskSecrets(value);
}

/** A copy of `value` with secret values masked. `value` is not modified. */
export function maskSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    // A private key is secret whatever it is stored under.
    return value.includes("PRIVATE KEY-----") ? maskSecretValue(value) : value;
  }
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!isPlainObject(value)) return value;

  const isJwk = typeof value.kty === "string";
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      isJwk && JWK_PRIVATE_KEYS.has(key)
        ? maskAll(child, new Set())
        : maskEntry(key, child),
    ]),
  );
}

/** `exporter`, handed records with their secret values masked. */
export function maskingExporter(exporter: Exporter): Exporter {
  return (data, fetchRelatedRecords, dataProvider, resource) =>
    exporter(
      data.map(maskSecrets),
      fetchRelatedRecords,
      dataProvider,
      resource,
    );
}
