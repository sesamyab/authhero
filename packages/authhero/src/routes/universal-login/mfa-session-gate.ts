/**
 * The MFA screens only work while the login session is waiting for MFA: after
 * the first factor, or for an enrollment link. Applied to the screens in the
 * registry, so it covers the pages and the screen API, GET and POST.
 */

import { HTTPException } from "hono/http-exception";
import { LoginSessionState } from "@authhero/adapter-interfaces";
import { isMfaLockedOut } from "../../authentication-flows/mfa-attempts";
import { createTranslation } from "../../i18n";
import { invalidSessionScreen } from "./screens/invalid-session";
import type {
  ScreenContext,
  ScreenDefinition,
  ScreenResult,
} from "./screens/types";

/**
 * The MFA screens. Those that verify a code name the prompt with their texts:
 * they also report a login session that ran out of attempts.
 */
const MFA_SCREENS = new Map<string, { codePrompt?: string }>([
  ["mfa-login-options", {}],
  ["mfa-phone-enrollment", {}],
  ["mfa-phone-challenge", { codePrompt: "mfa-phone" }],
  ["mfa-totp-enrollment", { codePrompt: "mfa-otp" }],
  ["mfa-totp-challenge", { codePrompt: "mfa-otp" }],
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

/** The closed-session screen with `text` as its message, and no form. */
async function closedSessionScreen(
  context: ScreenContext,
  text: string | undefined,
  title?: string,
): Promise<{ error: string; screen: ScreenResult }> {
  const { screen, branding } = await invalidSessionScreen(context);
  const error = text ?? screen.description ?? "Login session not found";
  return {
    error,
    screen: {
      branding,
      screen: {
        ...screen,
        title: title ?? screen.title,
        description: undefined,
        messages: [{ text: error, type: "error" }],
      },
    },
  };
}

/** What reloading a code screen shows once the attempts have run out. */
async function lockedOutScreen(
  context: ScreenContext,
  screenId: string,
  codePrompt: string,
): Promise<ScreenResult> {
  const { m } = createTranslation(
    codePrompt,
    screenId,
    context.language || "en",
    context.customText,
  );
  const { screen } = await closedSessionScreen(
    context,
    m["too-many-failures"]?.(),
    m.title?.(),
  );
  return screen;
}

/** Wrap an MFA screen with the session check; other screens are unchanged. */
export function withMfaSession(
  screenId: string,
  definition: ScreenDefinition,
): ScreenDefinition {
  const mfaScreen = MFA_SCREENS.get(screenId);
  if (!mfaScreen) return definition;
  const { codePrompt } = mfaScreen;
  const { get, post } = definition.handler;

  return {
    ...definition,
    handler: {
      get: async (context) => {
        const loginSession = getUserLoginSession(context);
        if (loginSession?.state !== LoginSessionState.AWAITING_MFA) {
          if (codePrompt && loginSession && isMfaLockedOut(loginSession)) {
            return lockedOutScreen(context, screenId, codePrompt);
          }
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
                  (codePrompt && isMfaLockedOut(loginSession)));
              // A screen rather than a throw, so the widget can show it.
              return allowed
                ? post(context, data)
                : closedSessionScreen(context, undefined);
            },
          }
        : {}),
    },
  };
}
