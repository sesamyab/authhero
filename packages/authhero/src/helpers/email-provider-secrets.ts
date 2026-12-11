import { EmailProvider } from "@authhero/adapter-interfaces";
import { isBlank, SECRET_MASK, secretHint } from "./connection-secrets";

type Credentials = EmailProvider["credentials"];

/**
 * How the management API treats each field of an email provider's
 * `credentials`.
 *
 * - `plain` fields are settings, returned as stored. Every other field,
 *   including any field of a provider not listed here, is write-only: it is
 *   left out of responses and replaced by a masked `<field>_hint`, the same
 *   way connection secrets are.
 * - `routingSafe` fields can change while a stored write-only field is kept.
 *   A change to any other field (a host, port, region, domain, tenant,
 *   connection string or an unlisted field) decides where the kept values are
 *   sent, so the write must provide them again.
 *
 * Auth0 returns `api_user`, `region`, `smtp_host`, `smtp_port` and
 * `smtp_user` and omits the rest. The identifiers the admin form shows
 * (`domain`, `accessKeyId`, `tenantId`, `clientId`) are returned as well.
 */
type ProviderFields = {
  plain: readonly string[];
  routingSafe: readonly string[];
};

const PROVIDER_FIELDS: Record<string, ProviderFields> = {
  mailgun: { plain: ["domain", "region"], routingSafe: ["api_key"] },
  sparkpost: { plain: ["region"], routingSafe: ["api_key"] },
  sendgrid: { plain: ["api_user"], routingSafe: ["api_user", "api_key"] },
  mandrill: { plain: [], routingSafe: ["api_key"] },
  resend: { plain: [], routingSafe: ["api_key"] },
  postmark: { plain: [], routingSafe: ["api_key"] },
  ses: {
    plain: ["accessKeyId", "region"],
    routingSafe: ["accessKeyId", "secretAccessKey"],
  },
  smtp: {
    plain: ["smtp_host", "smtp_port", "smtp_user"],
    routingSafe: ["smtp_user", "smtp_pass"],
  },
  azure_cs: {
    plain: ["tenantId", "clientId"],
    routingSafe: ["clientId", "clientSecret"],
  },
  ms365: {
    plain: ["tenantId", "clientId"],
    routingSafe: ["clientId", "clientSecret"],
  },
};

const HINT_SUFFIX = "_hint";

const NO_FIELDS: ProviderFields = { plain: [], routingSafe: [] };

// Own-property lookups only: a provider or field named after an
// Object.prototype member (`constructor`, `toString`) must not resolve to it.
function fieldsFor(providerName: string | undefined): ProviderFields {
  if (!providerName || !Object.hasOwn(PROVIDER_FIELDS, providerName)) {
    return NO_FIELDS;
  }
  return PROVIDER_FIELDS[providerName] ?? NO_FIELDS;
}

function ownValue(record: Credentials, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

// `__proto__` is never a credential field; assigning it would change the
// object's prototype instead of adding a key.
const RESERVED_KEY = "__proto__";

function isPlainField(providerName: string | undefined, key: string) {
  return fieldsFor(providerName).plain.includes(key);
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/**
 * The credentials as returned by the management API: plain fields as stored,
 * write-only fields replaced by `<field>_hint`.
 */
export function redactEmailProviderCredentials(
  providerName: string | undefined,
  credentials: Credentials | undefined,
): Credentials {
  const redacted: Credentials = {};
  for (const [key, value] of Object.entries(credentials ?? {})) {
    if (key === RESERVED_KEY) continue;
    if (isPlainField(providerName, key)) {
      redacted[key] = value;
    } else if (hasValue(value)) {
      redacted[`${key}${HINT_SUFFIX}`] = secretHint(value) ?? SECRET_MASK;
    }
  }
  return redacted;
}

export function stripEmailProviderSecrets<T extends Partial<EmailProvider>>(
  provider: T,
): T {
  if (!provider.credentials) return provider;
  return {
    ...provider,
    credentials: redactEmailProviderCredentials(
      provider.name,
      provider.credentials,
    ),
  };
}

/**
 * Normalizes incoming credentials:
 *   - drops the response-only `<field>_hint` keys;
 *   - drops write-only fields that are blank or null, so a form that submits
 *     an untouched secret input keeps the stored value;
 *   - drops write-only values that carry the mask, so a hint copied back into
 *     the field is never stored as the secret.
 */
export function normalizeEmailProviderCredentialWrites(
  providerName: string | undefined,
  credentials: Credentials,
): Credentials {
  const normalized: Credentials = {};
  for (const [key, value] of Object.entries(credentials)) {
    if (key === RESERVED_KEY || key.endsWith(HINT_SUFFIX)) continue;
    if (!isPlainField(providerName, key)) {
      if (value === undefined || value === null || isBlank(value)) continue;
      if (typeof value === "string" && value.includes(SECRET_MASK)) continue;
    }
    normalized[key] = value;
  }
  return normalized;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export type CredentialMergeResult =
  | { credentials: Credentials }
  | { missing: string[]; changed: string[] };

/**
 * Merges a write onto the stored credentials.
 *
 * Plain fields are replaced by the incoming set, as before. Write-only fields
 * the write leaves out keep their stored value, unless the provider changes:
 * a different `name` starts from the incoming credentials only.
 *
 * When the write keeps a stored write-only value but changes a field that
 * decides where it is sent, the kept fields are reported as `missing` and the
 * caller must reject the write.
 */
export function mergeEmailProviderCredentials(params: {
  storedName: string;
  storedCredentials: Credentials;
  nextName: string;
  incoming: Credentials;
}): CredentialMergeResult {
  const { storedName, storedCredentials, nextName, incoming } = params;

  if (storedName !== nextName) {
    return { credentials: { ...incoming } };
  }

  const { routingSafe } = fieldsFor(nextName);

  const kept = Object.keys(storedCredentials).filter(
    (key) =>
      !isPlainField(nextName, key) &&
      key !== RESERVED_KEY &&
      hasValue(ownValue(storedCredentials, key)) &&
      !Object.hasOwn(incoming, key),
  );

  const changed = Object.keys(incoming).filter(
    (key) =>
      !routingSafe.includes(key) &&
      !sameValue(incoming[key], ownValue(storedCredentials, key)),
  );

  if (kept.length > 0 && changed.length > 0) {
    return { missing: kept, changed };
  }

  const credentials: Credentials = { ...incoming };
  for (const key of kept) {
    credentials[key] = ownValue(storedCredentials, key);
  }
  return { credentials };
}
