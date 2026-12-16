import defaultMessages from "ra-language-english";
import polyglotI18nProvider from "ra-i18n-polyglot";
import type { I18nProvider } from "ra-core";

const FIELD_KEY = /^resources\.[^.]+\.fields\.(.+)$/;

// Acronyms ra-core's humanizer writes in lower case ("Last ip", "Logo url").
const ACRONYMS: Record<string, string> = {
  id: "ID",
  ip: "IP",
  url: "URL",
  uri: "URI",
  urls: "URLs",
  uris: "URIs",
};

/**
 * The label ra-core derives from a field's source, with acronyms in
 * capitals. ra-core humanizes `id` to "Id" and drops a trailing `_id`
 * entirely (`client_id` becomes "Client"), so fix both.
 */
export function fieldLabel(source: string, humanized: string): string {
  let label = humanized.replace(
    /\b(id|ip|urls?|uris?)\b/gi,
    (word) => ACRONYMS[word.toLowerCase()] ?? word,
  );
  if (/_id$/.test(source) && !/\bID$/.test(label)) label = `${label} ID`;
  return label;
}

/**
 * Resource names, singular |||| plural. ra-core reads these before a
 * resource's `options.label`, which has no singular form: without them a
 * create page says "Create Applications" and a resource with no label is
 * humanized from its route ("Custom-domains").
 */
const RESOURCE_NAMES: Record<string, string> = {
  clients: "Application |||| Applications",
  "custom-domains": "Custom domain |||| Custom domains",
  actions: "Action |||| Actions",
  "action-triggers": "Trigger |||| Triggers",
  "log-streams": "Log stream |||| Log streams",
  flows: "Form flow |||| Form flows",
  "resource-servers": "API |||| APIs",
  "signing-keys": "Signing key |||| Signing keys",
  "email-templates": "Email template |||| Email templates",
  hooks: "Trigger binding |||| Trigger bindings",
  "token-exchange-profiles":
    "Custom token exchange profile |||| Custom token exchange",
};

const messages = {
  ...defaultMessages,
  resources: Object.fromEntries(
    Object.entries(RESOURCE_NAMES).map(([resource, name]) => [
      resource,
      { name },
    ]),
  ),
};

const base = polyglotI18nProvider(
  () => messages,
  "en",
  [{ name: "en", value: "English" }],
  { allowMissing: true },
);

export const i18nProvider: I18nProvider = {
  ...base,
  translate: (key, options) => {
    const match = FIELD_KEY.exec(key);
    if (match && typeof options?._ === "string") {
      options = { ...options, _: fieldLabel(match[1], options._) };
    }
    return base.translate(key, options);
  },
};
