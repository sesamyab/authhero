import { Connection } from "@authhero/adapter-interfaces";
import { withoutSelfService } from "./self-service-connections";

// Auth0 omits secret fields from connection responses — callers must POST/PATCH
// to set them, and a missing value means "keep existing". Mirror that contract,
// but return a masked hint in a sibling `<field>_hint` so the admin UI can show
// that a secret is set, and which one, without ever exposing the value.
export const SECRET_OPTION_FIELDS = [
  { secret: "client_secret", hint: "client_secret_hint" },
  { secret: "app_secret", hint: "app_secret_hint" },
  { secret: "twilio_token", hint: "twilio_token_hint" },
] as const;

export type ConnectionOptions = NonNullable<Connection["options"]>;

export const SECRET_MASK = "••••••••";
const MASK = SECRET_MASK;
// Only reveal a prefix for secrets long enough that four characters don't
// meaningfully narrow them down — a short hand-written secret would otherwise
// leak a quarter of itself. The mask is a fixed width regardless of the real
// value, so the hint doesn't leak the length either.
const MIN_HINTABLE_LENGTH = 16;
const HINT_PREFIX_LENGTH = 4;

export function secretHint(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }
  return value.length >= MIN_HINTABLE_LENGTH
    ? `${value.slice(0, HINT_PREFIX_LENGTH)}${MASK}`
    : MASK;
}

// Written by the `google-apps` setup. Not even a hint is returned: they are
// tokens nobody has ever typed in, and whether the setup is done shows from
// `admin_access_token_expiresin`.
const HIDDEN_OPTION_FIELDS = [
  "admin_access_token",
  "admin_refresh_token",
] as const;

/** Options that a write without them leaves as they are. */
export const KEPT_OPTION_FIELDS = [
  ...SECRET_OPTION_FIELDS.map(({ secret }) => secret),
  ...HIDDEN_OPTION_FIELDS,
  "admin_access_token_expiresin",
] as const;

// Replace every secret in an options object with its masked hint. Used for
// responses and for audit-log payloads, which would otherwise persist the
// plaintext secret in the logs table.
export function redactSecretOptions(
  options: ConnectionOptions,
): ConnectionOptions {
  const redacted = { ...options };

  for (const { secret, hint } of SECRET_OPTION_FIELDS) {
    const masked = secretHint(redacted[secret]);
    delete redacted[secret];
    if (masked) {
      redacted[hint] = masked;
    } else {
      delete redacted[hint];
    }
  }

  for (const field of HIDDEN_OPTION_FIELDS) {
    delete redacted[field];
  }

  // The upstream migration credentials live one level down.
  if (redacted.configuration) {
    const configuration = { ...redacted.configuration };
    const masked = secretHint(configuration.client_secret);
    delete configuration.client_secret;
    if (masked) {
      configuration.client_secret_hint = masked;
    } else {
      delete configuration.client_secret_hint;
    }
    redacted.configuration = configuration;
  }

  return redacted;
}

// Normalize the options of an incoming write:
//   - drop the response-only hints, so a client that echoes a GET response back
//     into a PATCH can't persist "3a9f••••••••" as connection state;
//   - drop blank secrets, so a form that submits an untouched, empty secret
//     input is treated as "keep existing" rather than wiping the stored value.
// A secret therefore can't be cleared by sending "" — delete the connection or
// set a new value instead.
export function normalizeSecretWrites(
  options: ConnectionOptions,
): ConnectionOptions {
  const normalized = { ...options };

  for (const { secret, hint } of SECRET_OPTION_FIELDS) {
    delete normalized[hint];
    if (isBlank(normalized[secret])) {
      delete normalized[secret];
    }
  }

  for (const field of HIDDEN_OPTION_FIELDS) {
    if (isBlank(normalized[field])) {
      delete normalized[field];
    }
  }

  if (normalized.configuration) {
    const configuration = { ...normalized.configuration };
    delete configuration.client_secret_hint;
    if (isBlank(configuration.client_secret)) {
      delete configuration.client_secret;
    }
    normalized.configuration = configuration;
  }

  return normalized;
}

export function isBlank(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

// Redacts secret options and drops the internal Self-Service SSO state, which
// is not part of Auth0's connection object. Every connection the Management
// API returns (or logs) goes through here.
export function stripConnectionSecrets(connection: Connection): Connection {
  const publicConnection: Connection = withoutSelfService(connection);
  if (!publicConnection.options) return publicConnection;
  return {
    ...publicConnection,
    options: redactSecretOptions(publicConnection.options),
  };
}
