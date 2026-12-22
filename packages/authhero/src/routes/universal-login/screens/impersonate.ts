/**
 * Impersonate screen - allows users with impersonation permission to
 * continue as themselves or switch to another user
 *
 * Corresponds to: /u/impersonate
 */

import type { UiScreen, FormNodeComponent } from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import { HTTPException } from "hono/http-exception";
import { escapeHtml } from "../sanitization-utils";
import {
  createFrontChannelAuthResponse,
  completeLoginSessionHook,
  supportsImpersonation,
} from "../../../authentication-flows/common";
import { logMessage } from "../../../helpers/logging";
import { LOGIN_BASE_PATH } from "../../../login-path";
import {
  canImpersonate,
  isReassignedSession,
} from "../../../helpers/impersonation";
import { getMissingConsentScopes } from "../../../helpers/consent";
import { isSessionLive } from "../../../helpers/session-transfer";
import { resolvePrimaryUser } from "../../../helpers/users";
import {
  AuthorizationResponseMode,
  LogTypes,
  User,
} from "@authhero/adapter-interfaces";
import { updateLoginSessionData } from "../../../state-machines/login-session-data";
import {
  LoginSessionEventType,
  readLoginSessionData,
} from "../../../state-machines/login-session";

/**
 * Create the impersonate screen
 */
export async function impersonateScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const {
    ctx,
    tenant,
    client,
    branding,
    state,
    errors,
    routePrefix = LOGIN_BASE_PATH,
  } = context;

  // Get login session
  const loginSession = await ctx.env.data.loginSessions.get(tenant.id, state);
  if (!loginSession) {
    throw new HTTPException(400, { message: "Login session not found" });
  }

  if (!loginSession.session_id) {
    throw new HTTPException(400, {
      message: "No session linked to login session",
    });
  }

  // Get the current session
  const session = await ctx.env.data.sessions.get(
    tenant.id,
    loginSession.session_id,
  );

  if (!isSessionLive(session) || isReassignedSession(session)) {
    throw new HTTPException(400, { message: "Session not found" });
  }

  // Get the current user
  const user = await ctx.env.data.users.get(tenant.id, session.user_id);

  if (!user) {
    throw new HTTPException(400, { message: "User not found" });
  }

  // Check if current user has impersonation permission
  if (!(await canImpersonate(ctx, tenant.id, user))) {
    // Return an error screen
    const errorScreen: UiScreen = {
      name: "impersonate",
      // Action points to HTML endpoint for no-JS fallback
      action: `${routePrefix}/impersonate?state=${encodeURIComponent(state)}`,
      method: "POST",
      title: "Access Denied",
      description: "You do not have permission to impersonate other users.",
      components: [],
      messages: [
        {
          id: 1,
          text: "You do not have permission to impersonate other users.",
          type: "error",
        },
      ],
    };

    return {
      screen: errorScreen,
      branding,
    };
  }

  // Mirrors the classic /u/impersonate page: a primary "Continue" that keeps
  // the signed-in user, and a separate box for switching to another user.
  // Both buttons submit the same form; the handler tells them apart by the
  // button id the widget posts (`continue` / `impersonate`).
  const components: FormNodeComponent[] = [
    {
      id: "current-user",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: `<p>Current user: <strong>${escapeHtml(user.email || user.user_id)}</strong></p>`,
      },
      order: 0,
    },
    {
      id: "continue",
      type: "NEXT_BUTTON",
      category: "BLOCK",
      visible: true,
      config: {
        text: "Continue",
        skip_validation: true,
      },
      order: 1,
    },
    {
      id: "divider",
      type: "DIVIDER",
      category: "BLOCK",
      visible: true,
      config: {
        text: "Impersonate another user",
      },
      order: 2,
    },
    {
      id: "user_id",
      type: "TEXT",
      category: "FIELD",
      visible: true,
      label: "User ID",
      config: {
        placeholder: "Enter user ID to impersonate",
      },
      required: false,
      order: 3,
      messages: errors?.user_id
        ? [{ text: errors.user_id, type: "error" as const }]
        : undefined,
    },
    {
      id: "impersonate",
      type: "NEXT_BUTTON",
      category: "BLOCK",
      visible: true,
      config: {
        text: "Impersonate",
        variant: "secondary",
      },
      order: 4,
    },
  ];

  const screen: UiScreen = {
    name: "impersonate",
    // Action points to HTML endpoint for no-JS fallback
    action: `${routePrefix}/impersonate?state=${encodeURIComponent(state)}`,
    method: "POST",
    title: "Impersonation",
    description: client.name
      ? `Impersonation for ${escapeHtml(client.name)}`
      : "User impersonation",
    components,
  };

  return {
    screen,
    branding,
  };
}

/**
 * Handle impersonate form submission
 */
async function handleImpersonateSubmit(
  context: ScreenContext,
  data: Record<string, unknown>,
): Promise<
  | { screen: ScreenResult }
  | { redirect: string; cookies?: string[] }
  | { error: string; screen: ScreenResult }
  | { response: Response }
> {
  const { ctx, tenant, client, state } = context;

  // Get login session
  const loginSession = await ctx.env.data.loginSessions.get(tenant.id, state);
  if (!loginSession) {
    throw new HTTPException(400, { message: "Login session not found" });
  }

  if (!loginSession.session_id) {
    throw new HTTPException(400, {
      message: "No session linked to login session",
    });
  }

  // Get the current session
  const currentSession = await ctx.env.data.sessions.get(
    tenant.id,
    loginSession.session_id,
  );

  if (!isSessionLive(currentSession) || isReassignedSession(currentSession)) {
    throw new HTTPException(400, { message: "Current session not found" });
  }

  // Get the current user
  const currentUser = await ctx.env.data.users.get(
    tenant.id,
    currentSession.user_id,
  );

  if (!currentUser) {
    throw new HTTPException(400, { message: "Current user not found" });
  }

  // Check if current user has impersonation permission
  if (!(await canImpersonate(ctx, tenant.id, currentUser))) {
    throw new HTTPException(403, {
      message: "Access denied: insufficient permissions",
    });
  }

  const userIdToImpersonate =
    typeof data.user_id === "string" ? data.user_id.trim() : "";
  // The widget posts the clicked button's id. "Continue" always keeps the
  // current user; otherwise a filled-in user id (Enter in the field, or the
  // no-JS form where only the secondary button carries a name) impersonates.
  const continueClicked = data.continue === "true";
  const impersonateClicked = data.impersonate === "true";

  if (impersonateClicked && !userIdToImpersonate) {
    return {
      error: "User ID is required",
      screen: await impersonateScreen({
        ...context,
        errors: { user_id: "User ID is required" },
      }),
    };
  }

  // The identity cluster's root: tokens name the primary user.
  const enteredUser =
    continueClicked || !userIdToImpersonate
      ? undefined
      : await ctx.env.data.users.get(tenant.id, userIdToImpersonate);
  const targetUser = enteredUser
    ? await resolvePrimaryUser(ctx.env.data.users, tenant.id, enteredUser)
    : undefined;
  const signedInPrimary = await resolvePrimaryUser(
    ctx.env.data.users,
    tenant.id,
    currentUser,
  );

  if (
    continueClicked ||
    !userIdToImpersonate ||
    targetUser?.user_id === signedInPrimary.user_id
  ) {
    // Forget a user picked earlier in this login, e.g. before going back.
    if (readLoginSessionData(loginSession.state_data).impersonation) {
      await updateLoginSessionData(
        ctx.env.data.loginSessions,
        tenant.id,
        loginSession.id,
        {
          type: LoginSessionEventType.UPDATE_CONTEXT,
          data: { impersonation: undefined },
        },
      );
    }
    await completeLoginSessionHook(ctx, tenant.id, loginSession);

    return toScreenResult(
      await createFrontChannelAuthResponse(ctx, {
        client,
        authParams: loginSession.authParams,
        loginSession,
        user: currentUser,
        existingSessionIdToLink: currentSession.id,
        skipHooks: true, // They ran before this page was shown
      }),
    );
  }

  // Every refused attempt is logged for auditing, with both users.
  const logRefusal = (reason: string, user?: User) =>
    logMessage(ctx, tenant.id, {
      type: LogTypes.FAILED_IMPERSONATION,
      description: `User ${currentUser.email || currentUser.user_id} failed to impersonate ${reason}`,
      userId: currentUser.user_id,
      impersonation: {
        impersonator: {
          user_id: currentUser.user_id,
          email: currentUser.email,
        },
        user: {
          user_id: user?.user_id ?? userIdToImpersonate,
          email: user?.email,
        },
      },
    });
  const refuse = async (message: string, reason: string, user?: User) => {
    logRefusal(reason, user);
    return {
      error: message,
      screen: await impersonateScreen({
        ...context,
        errors: { user_id: message },
      }),
    };
  };

  // Still linked after resolving means the chain has no root to sign in as.
  if (!targetUser || targetUser.linked_to) {
    return refuse(
      "User not found",
      `non-existent user: ${userIdToImpersonate}`,
    );
  }
  const targetName = targetUser.email || targetUser.user_id;

  if (!supportsImpersonation(loginSession.state_data)) {
    return refuse(
      "Impersonation is not available for this login",
      `${targetName}: not available for this login`,
      targetUser,
    );
  }

  // Consent is the user's own to give, so it has to be there already.
  if (
    !client.is_first_party &&
    loginSession.authParams.response_mode !==
      AuthorizationResponseMode.WEB_MESSAGE
  ) {
    const missing = await getMissingConsentScopes(ctx, {
      tenantId: tenant.id,
      userId: targetUser.user_id,
      clientId: client.client_id,
      requestedScopes:
        loginSession.authParams.scope?.split(" ").filter(Boolean) ?? [],
    });
    if (missing.length > 0) {
      return refuse(
        "The user has not given this application consent",
        `${targetName}: consent is missing for ${missing.join(" ")}`,
        targetUser,
      );
    }
  }

  await completeLoginSessionHook(ctx, tenant.id, loginSession);

  // Only the code and tokens are the target's: the browser session stays the
  // current user's. The success is logged where the login completes.
  try {
    return toScreenResult(
      await createFrontChannelAuthResponse(ctx, {
        client,
        authParams: loginSession.authParams,
        loginSession,
        user: targetUser,
        existingSessionIdToLink: currentSession.id,
        impersonatingUser: currentUser,
        skipHooks: true, // Skip post-login hooks during impersonation
      }),
    );
  } catch (error) {
    // E.g. scopes or an organization the target has no access to.
    logRefusal(`${targetName}: the login was refused`, targetUser);
    throw error;
  }
}

/**
 * The redirect and cookies of an auth response. Non-redirect responses (e.g.
 * the SAML POST form) are passed through as-is.
 */
function toScreenResult(
  response: Response,
): { redirect: string; cookies: string[] } | { response: Response } {
  const location = response.headers.get("Location");
  return location
    ? { redirect: location, cookies: response.headers.getSetCookie?.() || [] }
    : { response };
}

/**
 * Screen definition for the impersonate screen
 */
export const impersonateScreenDefinition: ScreenDefinition = {
  id: "impersonate",
  name: "Impersonate",
  description: "Allows users with permission to impersonate other users",
  handler: {
    get: impersonateScreen,
    post: handleImpersonateSubmit,
  },
};
