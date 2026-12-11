import { useRecordContext } from "ra-core";
import { SecretInput } from "@/common/SecretInput";

/**
 * The Management API returns `client_secret` only to tokens holding
 * `read:client_keys`. Without it the loaded client has no secret, although
 * the stored one is still there.
 */
export function isClientSecretHidden(
  record: { [key: string]: unknown } | undefined,
): boolean {
  if (!record) return false;
  return (
    typeof record.client_secret !== "string" || record.client_secret === ""
  );
}

export const HIDDEN_SECRET_HELPER_TEXT =
  "Hidden: reading the client secret requires the read:client_keys permission. Leave blank to keep it. Replacing it requires update:client_keys.";

export function ClientSecretInput() {
  const record = useRecordContext();
  if (!isClientSecretHidden(record)) {
    return <SecretInput source="client_secret" />;
  }
  return (
    <SecretInput
      source="client_secret"
      placeholder="Hidden"
      helperText={HIDDEN_SECRET_HELPER_TEXT}
    />
  );
}
