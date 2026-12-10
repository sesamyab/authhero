export const PROVIDER_CHOICES = [
  { id: "mailgun", name: "Mailgun" },
  { id: "mandrill", name: "Mandrill" },
  { id: "sendgrid", name: "SendGrid" },
  { id: "ses", name: "Amazon SES" },
  { id: "sparkpost", name: "SparkPost" },
  { id: "smtp", name: "SMTP" },
  { id: "azure_cs", name: "Azure Communication Services" },
  // No built-in sender: the server hands it to its `emailService` adapter
  // (the Cloudflare `send_email` binding). Takes no credentials.
  { id: "cloudflare", name: "Cloudflare" },
  { id: "custom", name: "Custom (action)" },
];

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
 * Shape the form values before saving. Everything else (`name`, `enabled`,
 * other providers' credentials, and the config-inheritance fields `scope`,
 * `override`, `enforce`) passes through as loaded.
 *
 * - Cloudflare takes no credentials, so it saves `credentials: {}` even when
 *   the form still holds keys from a previously selected provider.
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

  if (result.name === "cloudflare") {
    result.credentials = {};
  }

  return result as T;
}
