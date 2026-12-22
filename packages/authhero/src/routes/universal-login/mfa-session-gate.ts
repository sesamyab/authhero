/**
 * The MFA screens only work while the login session is waiting for MFA: after
 * the first factor, or for an enrollment link. Applied to the screens in the
 * registry, so it covers the pages and the screen API, GET and POST.
 */

import { HTTPException } from "hono/http-exception";
import { LoginSessionState } from "@authhero/adapter-interfaces";
import { isMfaLockedOut } from "../../authentication-flows/mfa-attempts";
import { invalidSessionScreen } from "./screens/invalid-session";
import type {
  ScreenContext,
  ScreenDefinition,
  ScreenResult,
} from "./screens/types";

/**
 * The MFA screens. `verifiesCode` marks those whose submission reports a
 * login session that ran out of attempts, so it is passed on to them.
 */
const MFA_SCREENS = new Map([
  ["mfa-login-options", { verifiesCode: false }],
  ["mfa-phone-enrollment", { verifiesCode: false }],
  ["mfa-phone-challenge", { verifiesCode: true }],
  ["mfa-totp-enrollment", { verifiesCode: true }],
  ["mfa-totp-challenge", { verifiesCode: true }],
]);

/**
 * The login session of the request when it has a user, as loaded by
 * `initJSXRoute` before any screen handler runs.
 */
function getUserLoginSession({ ctx, state }: ScreenContext) {
  const { loginSession } = ctx.var;
  return loginSession?.id === state && loginSession.user_id
    ? loginSession
    : undefined;
}

/** A screen rather than a throw, so the widget can show it. */
async function refuseSubmission(
  context: ScreenContext,
): Promise<{ error: string; screen: ScreenResult }> {
  const { screen, branding } = await invalidSessionScreen(context);
  const error = screen.description ?? "Login session not found";
  return {
    error,
    screen: {
      branding,
      screen: {
        ...screen,
        description: undefined,
        messages: [{ text: error, type: "error" }],
      },
    },
  };
}

/** Wrap an MFA screen with the session check; other screens are unchanged. */
export function withMfaSession(
  screenId: string,
  definition: ScreenDefinition,
): ScreenDefinition {
  const mfaScreen = MFA_SCREENS.get(screenId);
  if (!mfaScreen) return definition;
  const { get, post } = definition.handler;

  return {
    ...definition,
    handler: {
      get: async (context) => {
        const loginSession = getUserLoginSession(context);
        if (loginSession?.state !== LoginSessionState.AWAITING_MFA) {
          throw new HTTPException(400, { message: "Login session not found" });
        }
        return get(context);
      },
      ...(post
        ? {
            post: (context, data) => {
              const loginSession = getUserLoginSession(context);
              const allowed =
                loginSession &&
                (loginSession.state === LoginSessionState.AWAITING_MFA ||
                  (mfaScreen.verifiesCode && isMfaLockedOut(loginSession)));
              return allowed ? post(context, data) : refuseSubmission(context);
            },
          }
        : {}),
    },
  };
}
