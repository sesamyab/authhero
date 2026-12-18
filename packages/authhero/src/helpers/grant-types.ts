import { GrantType } from "@authhero/adapter-interfaces";

/**
 * Short grant ids the admin console wrote into `client.grant_types` before it
 * switched to the canonical wire values. They are folded into their wire form
 * before the §5.2 comparison so existing client rows keep working without a
 * data migration. `mfa` is deliberately absent: no MFA grant is implemented at
 * the token endpoint, so it has no wire value to map onto yet.
 */
const LEGACY_GRANT_TYPE_IDS: Record<string, string> = {
  device_code: GrantType.DeviceCode,
  passwordless_otp: GrantType.OTP,
};

/**
 * Whether the client is registered for a grant type. Only restrictive when the
 * client explicitly lists `grant_types`: clients with an empty/undefined list
 * (legacy / unconfigured) may use every grant.
 */
export function isGrantTypeAllowed(
  client: { grant_types?: string[] | undefined },
  grantType: string,
): boolean {
  const allowed = client.grant_types?.map(
    (id) => LEGACY_GRANT_TYPE_IDS[id] ?? id,
  );
  return !allowed || allowed.length === 0 || allowed.includes(grantType);
}
