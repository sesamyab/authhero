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
 * Whether a `q` or `sort` value names one of the key fields. Compared without
 * regard to case or Lucene syntax, as some adapters resolve unknown field
 * names straight to (case-insensitive) SQL columns.
 */
export function namesClientKeyField(value: string | undefined): boolean {
  if (!value) return false;
  const lowered = value.toLowerCase();
  return CLIENT_KEY_FIELDS.some((field) => lowered.includes(field));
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
