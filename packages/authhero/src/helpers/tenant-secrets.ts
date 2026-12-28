import { isBlank } from "./connection-secrets";

/** What the Management API returns in place of a stored tenant secret. */
export const TENANT_SECRET_MASK = "********";

// Structural, so it covers a tenant, an insert and a patch.
type TenantMfa = { mfa?: { twilio?: { auth_token?: string } } };

/**
 * Masks the tenant's secrets (`mfa.twilio.auth_token`). Every tenant the
 * Management API returns goes through here.
 */
export function maskTenantSecrets<T extends TenantMfa>(tenant: T): T {
  const twilio = tenant.mfa?.twilio;
  if (!twilio?.auth_token) return tenant;
  return {
    ...tenant,
    mfa: {
      ...tenant.mfa,
      twilio: { ...twilio, auth_token: TENANT_SECRET_MASK },
    },
  };
}

/**
 * Drops a masked or blank secret from a tenant write. Clients send whole
 * tenant records back, so either means "keep the stored value", the same as
 * leaving it out.
 */
export function dropMaskedTenantSecrets<T extends TenantMfa>(write: T): T {
  const twilio = write.mfa?.twilio;
  if (
    !twilio ||
    (twilio.auth_token !== TENANT_SECRET_MASK && !isBlank(twilio.auth_token))
  ) {
    return write;
  }
  const { auth_token: _masked, ...rest } = twilio;
  return { ...write, mfa: { ...write.mfa, twilio: rest } };
}
