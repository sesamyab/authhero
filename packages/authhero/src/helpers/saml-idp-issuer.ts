import type { Context } from "hono";
import type { Bindings, Variables } from "../types";
import { getTenantBaseUrl } from "./tenant-base-url";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function samlpAddon(addons: unknown): Record<string, unknown> | undefined {
  if (!isRecord(addons)) return undefined;
  const samlp = addons.samlp;
  return isRecord(samlp) ? samlp : undefined;
}

/**
 * The entityID AuthHero uses as SAML IdP for a client: the metadata's
 * `entityID` and the `Issuer` of its assertions and logout responses.
 *
 * `addons.samlp.issuer` (Auth0's override) when set. Clients configured
 * before it existed have none and keep the deployment-wide `ISSUER` they
 * always had: an SP pins the entityID in its trust configuration, so it must
 * never change under it. New SAML clients get the tenant's issuer URL written
 * to `addons.samlp.issuer` when they are configured (`withSamlIdpIssuer`).
 */
export function getSamlIdpEntityId(
  env: Bindings,
  client: { addons?: unknown },
): string {
  const issuer = samlpAddon(client.addons)?.issuer;
  return typeof issuer === "string" && issuer.length > 0 ? issuer : env.ISSUER;
}

/**
 * Pin `addons.samlp.issuer` when a client is written through the Management
 * API, so the entityID an SP trusts never moves:
 *
 * - an explicit (non-empty) `issuer` in the request is kept;
 * - a client that already had the SAML addon keeps its stored `issuer`, or,
 *   without one, the deployment-wide `ISSUER` it has always used;
 * - a client that gets the SAML addon for the first time gets the tenant's
 *   issuer URL (`getTenantBaseUrl`): its custom domain or subdomain, else the
 *   shared `ISSUER`. Written once, so adding a custom domain later doesn't
 *   change it.
 *
 * Returns `addons` unchanged when it carries no SAML addon.
 */
export async function withSamlIdpIssuer(
  ctx: Ctx,
  tenantId: string,
  addons: Record<string, unknown> | undefined,
  previousAddons?: unknown,
): Promise<Record<string, unknown> | undefined> {
  const samlp = samlpAddon(addons);
  if (!addons || !samlp) return addons;
  // Only a non-empty string is an explicit choice. Forms send an untouched
  // field as null or "", which must not opt a client out of pinning.
  if (typeof samlp.issuer === "string" && samlp.issuer.length > 0) {
    return addons;
  }

  const previous = samlpAddon(previousAddons);
  let issuer: string | undefined;
  if (previous) {
    // Existing SAML client: keep what it has, never assign a new entityID.
    issuer = typeof previous.issuer === "string" ? previous.issuer : undefined;
  } else {
    issuer = (await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" }))
      .url;
  }
  if (!issuer) {
    // Drop an empty value rather than store it.
    const { issuer: _empty, ...rest } = samlp;
    return "issuer" in samlp ? { ...addons, samlp: rest } : addons;
  }
  return { ...addons, samlp: { ...samlp, issuer } };
}
