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

/**
 * Written only by the `google-apps` setup, after Google has confirmed who
 * consented. A Management API write can't set them.
 */
const SETUP_OPTION_FIELDS = [
  ...HIDDEN_OPTION_FIELDS,
  "admin_access_token_expiresin",
] as const;

/** Options that a write without them leaves as they are. */
export const KEPT_OPTION_FIELDS = [
  ...SECRET_OPTION_FIELDS.map(({ secret }) => secret),
  ...SETUP_OPTION_FIELDS,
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
//     input is treated as "keep existing" rather than wiping the stored value;
//   - drop what only the google-apps setup may write, so a caller can't make
//     a connection look consented with a token of its own.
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

  for (const field of SETUP_OPTION_FIELDS) {
    delete normalized[field];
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

// Option fields that decide where a connection's secrets are sent, per
// strategy. A write that keeps a stored secret (leaves it out or sends it
// blank) while changing one of these must provide the secret again, so a
// stored secret is never sent to a destination it was not entered for.
const OAUTH_DESTINATIONS = [
  "authorization_endpoint",
  "token_endpoint",
  "discovery_url",
  "issuer",
  "domain",
] as const;

const SECRET_DESTINATIONS: Record<string, readonly string[]> = {
  oidc: OAUTH_DESTINATIONS,
  okta: OAUTH_DESTINATIONS,
  oauth2: OAUTH_DESTINATIONS,
  // The Microsoft tenant the secret is sent to.
  waad: ["realms", "domain", "tenant_domain"],
  // Twilio: the account the token belongs to, and the provider itself.
  sms: ["twilio_sid", "provider"],
  // Providers with fixed endpoints.
  apple: [],
  facebook: [],
  github: [],
  "google-apps": [],
  "google-oauth2": [],
  vipps: [],
  windowslive: [],
};

// For a strategy not listed above, any field that looks like a URL, host or
// domain is treated as deciding where the secret is sent.
// These URLs never receive a secret: `callback_url` is the redirect_uri the
// browser returns to, and `icon_url` is the login button's image.
const NON_DESTINATION_URLS: readonly string[] = ["callback_url", "icon_url"];
const URL_LIKE_KEY = /(url|uri|endpoint|domain|issuer|host|realms?)$/i;
const URL_LIKE_VALUE = /^[a-z][a-z0-9+.-]*:\/\//i;

function isUrlLike(key: string, ...values: unknown[]): boolean {
  if (NON_DESTINATION_URLS.includes(key)) return false;
  return (
    URL_LIKE_KEY.test(key) ||
    values.some(
      (value) => typeof value === "string" && URL_LIKE_VALUE.test(value),
    )
  );
}

function sameOption(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// A destination counts as changed when the write sets it to a different
// value. Leaving it out removes it, which sends the secret nowhere.
function changedTo(next: unknown, before: unknown): boolean {
  return (
    next !== undefined &&
    next !== null &&
    next !== "" &&
    !sameOption(next, before)
  );
}

export type KeptSecretsMergeResult = {
  options: ConnectionOptions;
  /** Paths of the secrets taken from the stored options. */
  kept: string[];
};

/**
 * Fills the secrets a normalized write left out from the stored options
 * ("missing = keep", as in Auth0).
 */
export function keepStoredSecrets(
  incoming: ConnectionOptions,
  stored: ConnectionOptions | undefined,
): KeptSecretsMergeResult {
  const options = { ...incoming };
  const kept: string[] = [];
  if (!stored) return { options, kept };

  for (const { secret } of SECRET_OPTION_FIELDS) {
    if (options[secret] === undefined && stored[secret] !== undefined) {
      options[secret] = stored[secret];
      kept.push(`options.${secret}`);
    }
  }

  // Written by the google-apps setup; a client can't send them (see
  // normalizeSecretWrites). They are kept as they are; a change of the
  // consent target drops them elsewhere.
  for (const field of KEPT_OPTION_FIELDS) {
    if (options[field] === undefined && stored[field] !== undefined) {
      options[field] = stored[field];
    }
  }

  const storedConfigSecret = stored.configuration?.client_secret;
  if (
    options.configuration &&
    options.configuration.client_secret === undefined &&
    storedConfigSecret !== undefined
  ) {
    options.configuration = {
      ...options.configuration,
      client_secret: storedConfigSecret,
    };
    kept.push("options.configuration.client_secret");
  }

  return { options, kept };
}

/**
 * The fields of a write that change where a kept secret is sent, or an empty
 * list when the kept secrets stay with their destination.
 */
export function secretDestinationChanges(params: {
  strategyBefore: string;
  strategyAfter: string;
  before: ConnectionOptions;
  after: ConnectionOptions;
  kept: string[];
}): { missing: string[]; changed: string[] } | undefined {
  const { strategyBefore, strategyAfter, before, after, kept } = params;
  const missing = new Set<string>();
  const changed = new Set<string>();

  const keptTopLevel = kept.filter(
    (path) => path !== "options.configuration.client_secret",
  );
  if (keptTopLevel.length > 0) {
    const destinations = SECRET_DESTINATIONS[strategyAfter];
    const fields = new Set<string>([
      ...Object.keys(after),
      ...Object.keys(before),
    ]);
    const changedFields = [...fields].filter((key) => {
      if (key === "configuration") return false;
      const isDestination = destinations
        ? destinations.includes(key)
        : isUrlLike(key, after[key], before[key]);
      return isDestination && changedTo(after[key], before[key]);
    });
    if (strategyAfter !== strategyBefore) changed.add("strategy");
    for (const key of changedFields) changed.add(`options.${key}`);
    if (changed.size > 0) keptTopLevel.forEach((path) => missing.add(path));
  }

  // The upstream migration secret is sent to the configured token endpoint,
  // and a change of strategy counts as a change of destination for it too.
  if (kept.includes("options.configuration.client_secret")) {
    const next = after.configuration?.token_endpoint;
    const previous = before.configuration?.token_endpoint;
    if (changedTo(next, previous)) {
      changed.add("options.configuration.token_endpoint");
      missing.add("options.configuration.client_secret");
    }
    if (strategyAfter !== strategyBefore) {
      changed.add("strategy");
      missing.add("options.configuration.client_secret");
    }
  }

  return missing.size > 0
    ? { missing: [...missing], changed: [...changed] }
    : undefined;
}
