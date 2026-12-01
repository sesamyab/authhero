import { asRecord } from "./row-access";
import type { ExportLine } from "./types";

function omit(value: unknown, ...fields: string[]) {
  const row = { ...asRecord(value) };
  for (const field of fields) delete row[field];
  return row;
}

/** Remove stored credential values without inserting placeholder credentials. */
export function redactCredentials(row: ExportLine): ExportLine | undefined {
  const data = asRecord(row.data);
  if (!data) return row;

  switch (row.entity) {
    // These records either require credentials to restore or have opaque
    // provider/handler config with no safe way to project the credential fields.
    case "email_providers":
    case "migration_sources":
    case "log_streams":
    case "proxy_routes":
    case "invites":
      return undefined;
    case "authentication_methods":
      // A TOTP enrollment without its seed cannot be restored.
      if (data.type === "totp") return undefined;
      return { ...row, data: omit(data, "totp_secret") };
    case "clients":
      return {
        ...row,
        data: omit(data, "client_secret", "signing_keys", "encryption_key"),
      };
    case "connections":
      return { ...row, data: omit(data, "options") };
    case "resource_servers":
      return { ...row, data: omit(data, "signing_secret") };
    case "tenants": {
      const mfa = asRecord(data.mfa);
      return mfa
        ? { ...row, data: { ...data, mfa: omit(mfa, "twilio") } }
        : row;
    }
    case "users":
      if (!Array.isArray(data.identities)) return row;
      return {
        ...row,
        data: {
          ...data,
          identities: data.identities.map((identity: unknown) =>
            omit(
              identity,
              "access_token",
              "access_token_secret",
              "refresh_token",
            ),
          ),
        },
      };
    case "actions":
    case "action_versions":
      if (!Array.isArray(data.secrets)) return row;
      return {
        ...row,
        data: {
          ...data,
          secrets: data.secrets.map((secret: unknown) => ({
            name: asRecord(secret)?.name,
          })),
        },
      };
    case "hook_code":
      return { ...row, data: omit(data, "secrets") };
    default:
      return row;
  }
}
