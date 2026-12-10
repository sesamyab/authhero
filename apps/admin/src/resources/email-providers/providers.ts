/**
 * Email providers the authhero server can send through. `mailgun`, `resend`
 * and `postmark` have built-in senders, `custom` runs the
 * custom-email-provider Action, and `cloudflare` is handed to the server's
 * `emailService` adapter (the Cloudflare `send_email` binding). Any other
 * stored name also goes to that adapter; see `getProviderChoices`.
 */
export const PROVIDER_CHOICES = [
  { id: "mailgun", name: "Mailgun" },
  { id: "resend", name: "Resend" },
  { id: "postmark", name: "Postmark" },
  { id: "cloudflare", name: "Cloudflare" },
  { id: "custom", name: "Custom (action)" },
];

/**
 * Credential keys each provider's server-side schema accepts
 * (`mailgunCredentialsSchema`, `resendCredentialsSchema`,
 * `postmarkCredentialsSchema`). Cloudflare takes none: the binding lives on
 * the server. Providers not listed here keep their credentials untouched.
 */
const CREDENTIAL_KEYS: Record<string, readonly string[]> = {
  mailgun: ["api_key", "domain", "region"],
  resend: ["api_key"],
  postmark: ["api_key"],
  cloudflare: [],
};

export function isKnownProvider(name: unknown): boolean {
  return PROVIDER_CHOICES.some((choice) => choice.id === name);
}

/**
 * The select's choices. A stored row whose name is not in the list (an older
 * row, or one set through the API) gets its own entry so the select shows it
 * and saving keeps it, instead of showing a blank select.
 */
export function getProviderChoices(storedName: unknown) {
  if (typeof storedName !== "string" || !storedName) return PROVIDER_CHOICES;
  if (isKnownProvider(storedName)) return PROVIDER_CHOICES;
  return [
    ...PROVIDER_CHOICES,
    { id: storedName, name: `${storedName} (not built in)` },
  ];
}

type EmailProviderFormData = {
  name?: string;
  credentials?: Record<string, unknown> | null;
  default_from_address?: string | null;
  [key: string]: unknown;
};

/**
 * Shape the form values before saving. Fields not handled here (`enabled`,
 * and the config-inheritance fields `scope`, `override`, `enforce`) pass
 * through as loaded.
 *
 * - For a listed provider, keep only the credential keys it accepts, so
 *   switching from e.g. Mailgun to Cloudflare stores `credentials: {}`
 *   rather than the old Mailgun keys.
 * - For `custom` and unlisted names, credentials are kept as stored.
 * - A cleared From address is dropped: the API accepts only a string.
 */
export function transformEmailProvider<T extends EmailProviderFormData>(
  data: T,
): T {
  const result: EmailProviderFormData = { ...data };

  if (
    result.default_from_address === null ||
    result.default_from_address === ""
  ) {
    delete result.default_from_address;
  }

  const keys = result.name ? CREDENTIAL_KEYS[result.name] : undefined;
  if (keys) {
    const credentials = result.credentials ?? {};
    result.credentials = Object.fromEntries(
      keys
        .filter(
          (key) => credentials[key] !== undefined && credentials[key] !== "",
        )
        .map((key) => [key, credentials[key]]),
    );
  }

  return result as T;
}
