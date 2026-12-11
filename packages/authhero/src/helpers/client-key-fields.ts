import { Client } from "@authhero/adapter-interfaces";
import { tokenHasAnyScope } from "../middlewares/authentication";

/**
 * Write-only client fields. As in Auth0's Management API, they are part of a
 * client response only for a caller holding one of `CLIENT_KEYS_READ_SCOPES`;
 * with just `read:clients` the client comes back without them. Creating a
 * client always returns them, since the caller would otherwise never learn a
 * generated secret.
 */
export const CLIENT_KEY_FIELDS = [
  "client_secret",
  "encryption_key",
  "signing_keys",
  "client_authentication_methods",
] as const;

export const CLIENT_KEYS_READ_SCOPES = [
  "read:client_keys",
  "read:client_credentials",
] as const;

type ClientKeyField = (typeof CLIENT_KEY_FIELDS)[number];

/** Whether the verified token in `ctx.var.user` may read the key fields. */
export function canReadClientKeys(user: unknown): boolean {
  return tokenHasAnyScope(user, CLIENT_KEYS_READ_SCOPES);
}

export function withoutClientKeys<T extends Partial<Client>>(
  client: T,
): Omit<T, ClientKeyField> {
  const {
    client_secret: _clientSecret,
    encryption_key: _encryptionKey,
    signing_keys: _signingKeys,
    client_authentication_methods: _clientAuthenticationMethods,
    ...rest
  } = client;
  return rest;
}

/**
 * Whether a field name refers to one of the key fields. Compared without
 * regard to case, and as a substring, as some adapters resolve unknown field
 * names straight to (case-insensitive) SQL columns.
 */
function isClientKeyFieldName(name: string): boolean {
  const lowered = name.toLowerCase();
  return CLIENT_KEY_FIELDS.some((field) => lowered.includes(field));
}

/** Whether a `sort` value (`field:1` or `field:-1`) names a key field. */
export function sortsOnClientKeyField(sort: string | undefined): boolean {
  return !!sort && isClientKeyFieldName(sort);
}

/**
 * Whether a Lucene `q` filters on a key field: `field:value`, `field=value`,
 * `-field:value` or `_exists_:field`. Only field names count, so a value such
 * as `name:"client_secret"` or a bare search term does not. Each
 * whitespace-separated part is checked on its own, which also covers quoted
 * values with spaces.
 */
export function filtersOnClientKeyField(q: string | undefined): boolean {
  if (!q) return false;
  return q.split(/\s+/).some((part) => {
    const clause = part.replace(/^[-+(]+/, "");
    const exists = clause.match(/^_exists_:(.*)$/);
    if (exists) return isClientKeyFieldName(exists[1] ?? "");
    const separator = clause.search(/[:=]/);
    return separator > 0 && isClientKeyFieldName(clause.slice(0, separator));
  });
}

/**
 * A blank `client_secret` in an update keeps the stored one, so a form that
 * submits an empty secret input cannot clear it.
 */
export function withoutBlankClientSecret<T extends { client_secret?: string }>(
  update: T,
): Omit<T, "client_secret"> & { client_secret?: string } {
  if (
    typeof update.client_secret !== "string" ||
    update.client_secret.trim() !== ""
  ) {
    return update;
  }
  const { client_secret: _clientSecret, ...rest } = update;
  return rest;
}

/**
 * Scopes that allow writing each key field, as in Auth0:
 * `client_authentication_methods` takes the client-credentials scope, the
 * others the client-keys scope.
 */
const CLIENT_KEY_WRITE_SCOPES: Record<
  ClientKeyField,
  { create: string[]; update: string[] }
> = {
  client_secret: {
    create: ["create:client_keys", "update:client_keys"],
    update: ["update:client_keys"],
  },
  encryption_key: {
    create: ["create:client_keys", "update:client_keys"],
    update: ["update:client_keys"],
  },
  signing_keys: {
    create: ["create:client_keys", "update:client_keys"],
    update: ["update:client_keys"],
  },
  client_authentication_methods: {
    create: ["create:client_credentials", "create:client_keys"],
    update: ["update:client_credentials", "update:client_keys"],
  },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return isPlainRecord(value) && Object.keys(value).length === 0;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && sameValue(a[key], b[key]))
    );
  }
  return false;
}

/**
 * Whether `value` changes the stored key field. Sending back the stored value,
 * or an empty value where nothing is stored, is not a change; nor is a blank
 * `client_secret`, which keeps the stored one.
 */
function changesKeyField(
  field: ClientKeyField,
  value: unknown,
  stored: unknown,
): boolean {
  if (value === undefined) return false;
  if (field === "client_secret") {
    if (typeof value !== "string" || value.trim() === "") return false;
    return value.trim() !== stored;
  }
  if (isEmptyValue(value) && isEmptyValue(stored)) return false;
  return !sameValue(value, stored);
}

/**
 * The scopes the caller is missing to write the key fields in `body`, or
 * `undefined` when it may. `body` must hold only the fields the request named,
 * and `stored` is the client before the write (none on create).
 */
export function missingClientKeyWriteScopes(
  user: unknown,
  body: Partial<Record<ClientKeyField, unknown>>,
  stored: Partial<Record<ClientKeyField, unknown>> | undefined,
  operation: "create" | "update",
): string[] | undefined {
  for (const field of CLIENT_KEY_FIELDS) {
    if (!changesKeyField(field, body[field], stored?.[field])) continue;
    const scopes = CLIENT_KEY_WRITE_SCOPES[field][operation];
    if (!tokenHasAnyScope(user, scopes)) return scopes;
  }
  return undefined;
}
