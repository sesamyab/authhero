/**
 * Account Apps screen - applications the user has granted access to
 *
 * Corresponds to: /u/account/apps
 *
 * Lists the user's consent grants (one per client) with the scopes granted and
 * when the application last used its access, and lets the user revoke a grant.
 * Revoking removes the grant and revokes the refresh tokens the user holds for
 * that client, so the application has to ask for consent again.
 */

import type {
  FormNodeComponent,
  Grant,
  RefreshToken,
  UiScreen,
} from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import { resolveAccountUser } from "./account-helpers";
import { escapeHtml } from "../sanitization-utils";
import {
  RICH_TEXT_ACTION_SCRIPT,
  richTextActionAttrs,
} from "./rich-text-actions";
import { createTranslation } from "../../../i18n";
import { listUserGrants, revokeGrant } from "../../../helpers/revoke-grant";
import { LOGIN_BASE_PATH } from "../../../login-path";

const REVOKE_ACTION_PREFIX = "revoke_grant:";

function appsTranslation(context: ScreenContext) {
  return createTranslation(
    "common",
    "account-apps",
    context.language || "en",
    context.customText,
  ).m;
}

/**
 * When the user's refresh tokens for each client were last used, by client id.
 * A token never exchanged counts from when it was issued.
 */
async function lastAccessByClient(
  context: ScreenContext,
  userId: string,
): Promise<Map<string, string>> {
  const { ctx, tenant } = context;
  const lastAccess = new Map<string, string>();
  const perPage = 100;
  let page = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { refresh_tokens } = await ctx.env.data.refreshTokens.list(
      tenant.id,
      { page, per_page: perPage, user_id: userId },
    );
    for (const token of refresh_tokens as RefreshToken[]) {
      const used = token.last_exchanged_at ?? token.created_at;
      const current = lastAccess.get(token.client_id);
      if (!current || used > current) lastAccess.set(token.client_id, used);
    }
    if (refresh_tokens.length < perPage) break;
    page++;
  }
  return lastAccess;
}

/**
 * Create the account-apps screen
 */
export async function accountAppsScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const {
    ctx,
    tenant,
    branding,
    state,
    routePrefix = LOGIN_BASE_PATH,
    messages,
  } = context;

  const { user } = await resolveAccountUser(context);
  const m = appsTranslation(context);
  const stateParam = encodeURIComponent(state);
  const locale = context.language || "en";

  const grants = await listUserGrants(ctx, tenant.id, user.user_id);
  const lastAccess =
    grants.length > 0
      ? await lastAccessByClient(context, user.user_id)
      : new Map<string, string>();

  const components: FormNodeComponent[] = [];

  if (grants.length === 0) {
    components.push({
      id: "no-apps",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: `<p style='color:#6b7280'>${escapeHtml(m.noApps())}</p>`,
      },
      order: 0,
    });
  } else {
    const rows = await Promise.all(
      grants.map(async (grant: Grant) => {
        const client = await ctx.env.data.clients.get(
          tenant.id,
          grant.clientID,
        );
        const name = client?.name || grant.clientID;
        const scopes = grant.scope.filter(Boolean);
        const lastUsed = lastAccess.get(grant.clientID);

        const scopesHtml =
          scopes.length > 0
            ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px">${scopes
                .map(
                  (scope) =>
                    `<span style="font-size:12px;padding:2px 8px;border-radius:9999px;background:#f3f4f6;color:#374151">${escapeHtml(scope)}</span>`,
                )
                .join("")}</div>`
            : "";
        const lastUsedHtml = `<div style="font-size:13px;color:#6b7280;margin-top:4px">${escapeHtml(
          lastUsed
            ? m.lastUsed({
                date: new Date(lastUsed).toLocaleDateString(locale),
              })
            : m.neverUsed(),
        )}</div>`;

        return `
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:12px 0;border-bottom:1px solid #e5e7eb">
            <div style="min-width:0">
              <div style="font-weight:500">${escapeHtml(name)}</div>
              ${lastUsedHtml}
              ${scopesHtml}
            </div>
            <button ${richTextActionAttrs({ action: `${REVOKE_ACTION_PREFIX}${grant.id}` })} style="padding:6px 16px;font-size:13px;color:#dc2626;border:1px solid #dc2626;border-radius:6px;background:transparent;cursor:pointer;white-space:nowrap">${escapeHtml(m.revokeButtonText())}</button>
          </div>
        `;
      }),
    );

    components.push({
      id: "apps-list",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: `<div>${rows.join("")}</div>`,
      },
      order: 0,
    });
  }

  const screen: UiScreen = {
    name: "account-apps",
    action: `${routePrefix}/account/apps?state=${stateParam}`,
    method: "POST",
    title: m.title(),
    description: m.description(),
    components,
    links: [
      {
        id: "back-to-account",
        text: m.backToAccountText(),
        href: `${routePrefix}/account?state=${stateParam}`,
      },
    ],
    messages,
  };

  return { screen, branding, extraScript: RICH_TEXT_ACTION_SCRIPT };
}

/**
 * Handle account-apps form submission
 */
async function handleAccountAppsSubmit(
  context: ScreenContext,
  data: Record<string, unknown>,
): Promise<
  | { screen: ScreenResult }
  | { redirect: string; cookies?: string[] }
  | { error: string; screen: ScreenResult }
  | { response: Response }
> {
  const { ctx, tenant } = context;

  const { user } = await resolveAccountUser(context);
  const m = appsTranslation(context);

  const action = typeof data.action === "string" ? data.action : "";
  if (!action.startsWith(REVOKE_ACTION_PREFIX)) {
    return { screen: await accountAppsScreen(context) };
  }

  const failed = async () => ({
    error: m.revokeFailed(),
    screen: await accountAppsScreen({
      ...context,
      messages: [{ text: m.revokeFailed(), type: "error" as const }],
    }),
  });

  const grantId = action.slice(REVOKE_ACTION_PREFIX.length);
  try {
    const grant = grantId
      ? await ctx.env.data.grants?.getById(tenant.id, grantId)
      : null;
    // Only the user's own grants can be revoked from here.
    if (!grant || grant.user_id !== user.user_id) {
      return failed();
    }
    if (!(await revokeGrant(ctx, tenant.id, grant))) {
      return failed();
    }
  } catch {
    return failed();
  }

  return {
    screen: await accountAppsScreen({
      ...context,
      messages: [{ text: m.revokeSuccess(), type: "success" }],
    }),
  };
}

/**
 * Screen definition for the account-apps screen
 */
export const accountAppsScreenDefinition: ScreenDefinition = {
  id: "account-apps",
  name: "Account Apps",
  description: "Applications the user has granted access to",
  handler: {
    get: accountAppsScreen,
    post: handleAccountAppsSubmit,
  },
};
