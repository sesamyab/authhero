import { updateLoginSessionData } from "../../../state-machines/login-session-data";
/**
 * MFA TOTP Challenge screen - for verifying authenticator app MFA code
 *
 * Corresponds to: /u2/mfa/totp-challenge
 */

import type { UiScreen, FormNodeComponent } from "@authhero/adapter-interfaces";
import { LoginSessionState, LogTypes } from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import { createTranslation } from "../../../i18n";
import { verifyTotpCode } from "../../../authentication-flows/mfa";
import {
  transitionLoginSession,
  LoginSessionEventType,
} from "../../../state-machines/login-session";
import { createFrontChannelAuthResponse } from "../../../authentication-flows/common";
import { logMessage } from "../../../helpers/logging";
import {
  checkMfaAttemptAllowed,
  isMfaLockedOut,
  recordMfaFailure,
} from "../../../authentication-flows/mfa-attempts";
import {
  rememberBrowserComponent,
  rememberBrowserCookies,
  withRememberBrowserCookies,
} from "./mfa-remember-browser";

/**
 * Create the mfa-totp-challenge screen
 */
export async function mfaTotpChallengeScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const { branding, state, errors, customText, routePrefix } = context;

  const locale = context.language || "en";
  const { m } = createTranslation(
    "mfa-otp",
    "mfa-totp-challenge",
    locale,
    customText,
  );

  const components: FormNodeComponent[] = [
    {
      id: "code",
      type: "CODE",
      category: "FIELD",
      visible: true,
      label: m.codePlaceholder(),
      config: {
        length: 6,
        mode: "numeric",
      },
      required: true,
      order: 0,
      messages: errors?.code
        ? [{ text: errors.code, type: "error" as const }]
        : undefined,
    },
  ];

  const rememberBrowser = await rememberBrowserComponent(
    context,
    (days) => m.rememberMeText({ days: String(days) }),
    1,
  );
  if (rememberBrowser) {
    // Auto-submit would post the code before the user can tick "remember
    // this browser" below it; a full code moves focus to the checkbox instead.
    const code = components[0];
    if (code?.type === "CODE") {
      code.config = { ...code.config, auto_submit: false };
    }
    components.push(rememberBrowser);
  }

  components.push({
    id: "submit",
    type: "NEXT_BUTTON",
    category: "BLOCK",
    visible: true,
    config: {
      text: m.continueButtonText(),
    },
    order: 2,
  });

  const screen: UiScreen = {
    name: "mfa-totp-challenge",
    action: `${routePrefix}/mfa/totp-challenge?state=${encodeURIComponent(state)}`,
    method: "POST",
    title: m.title(),
    description: m.description(),
    components,
  };

  return {
    screen,
    branding,
  };
}

/**
 * Get the TOTP secret for the current MFA enrollment from the login session state_data
 */
async function getEnrollmentSecret(
  ctx: ScreenContext["ctx"],
  tenantId: string,
  loginSession: { state_data?: string | null; user_id?: string | null },
): Promise<{ id: string; totp_secret: string } | undefined> {
  const stateData = loginSession.state_data
    ? JSON.parse(loginSession.state_data)
    : {};

  if (stateData.authenticationMethodId) {
    const enrollment = await ctx.env.data.authenticationMethods.get(
      tenantId,
      stateData.authenticationMethodId,
    );
    if (enrollment?.totp_secret) {
      return { id: enrollment.id, totp_secret: enrollment.totp_secret };
    }
  }

  if (loginSession.user_id) {
    const enrollments = await ctx.env.data.authenticationMethods.list(
      tenantId,
      loginSession.user_id,
    );
    const totpEnrollment = enrollments.find(
      (e) => e.type === "totp" && e.confirmed,
    );
    if (totpEnrollment?.totp_secret) {
      return {
        id: totpEnrollment.id,
        totp_secret: totpEnrollment.totp_secret,
      };
    }
  }

  return undefined;
}

/**
 * Screen definition for the mfa-totp-challenge screen
 */
export const mfaTotpChallengeScreenDefinition: ScreenDefinition = {
  id: "mfa-totp-challenge",
  name: "MFA TOTP Challenge",
  description: "Authenticator app code verification screen for MFA",
  handler: {
    get: mfaTotpChallengeScreen,
    post: async (context, data) => {
      const { ctx, client, state } = context;
      const code = (data.code as string)?.trim();

      const locale = context.language || "en";
      const { m } = createTranslation(
        "mfa-otp",
        "mfa-totp-challenge",
        locale,
        context.customText,
      );

      // Validate code is provided
      if (!code) {
        const errorMessage = m["invalid-code"]();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }

      // Get the login session
      const loginSession = await ctx.env.data.loginSessions.get(
        client.tenant.id,
        state,
      );

      const tooManyFailures = async () => {
        const errorMessage = m["too-many-failures"]();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      };

      if (loginSession && isMfaLockedOut(loginSession)) {
        return tooManyFailures();
      }

      if (
        !loginSession ||
        !loginSession.user_id ||
        loginSession.state !== LoginSessionState.AWAITING_MFA
      ) {
        const errorMessage = m["transaction-not-found"]();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }

      logMessage(ctx, client.tenant.id, {
        type: LogTypes.SECOND_FACTOR_STARTED,
        description: "MFA TOTP verification started",
        userId: loginSession.user_id,
      });

      // Get the TOTP secret
      const totpEnrollment = await getEnrollmentSecret(
        ctx,
        client.tenant.id,
        loginSession,
      );

      if (!totpEnrollment) {
        const errorMessage = m["transaction-not-found"]();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }

      if (
        !(await checkMfaAttemptAllowed(
          ctx,
          client.tenant.id,
          loginSession,
          loginSession.user_id,
        ))
      ) {
        return tooManyFailures();
      }

      // Verify the TOTP code, then atomically record its time step so the
      // same code cannot be accepted again within its window (#1666).
      let valid: boolean;
      try {
        const step = await verifyTotpCode(totpEnrollment.totp_secret, code);
        valid =
          step !== null &&
          (await ctx.env.data.authenticationMethods.consumeTotpStep(
            client.tenant.id,
            totpEnrollment.id,
            step,
          ));
      } catch (err) {
        logMessage(ctx, client.tenant.id, {
          type: LogTypes.MFA_AUTH_FAILED,
          description: `MFA TOTP verification error: ${err instanceof Error ? err.message : "unknown error"}`,
          userId: loginSession.user_id,
        });

        const errorMessage = m.unexpectedError();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }

      if (!valid) {
        logMessage(ctx, client.tenant.id, {
          type: LogTypes.MFA_AUTH_FAILED,
          description: "MFA TOTP verification failed - invalid code",
          userId: loginSession.user_id,
        });

        const { lockedOut } = await recordMfaFailure(
          ctx,
          client.tenant.id,
          loginSession.id,
          loginSession.user_id,
        );
        if (lockedOut) {
          return tooManyFailures();
        }

        const errorMessage = m["invalid-code"]();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }

      try {
        const stateData = loginSession.state_data
          ? JSON.parse(loginSession.state_data)
          : {};

        // If enrolling, confirm the enrollment
        if (stateData.authenticationMethodId) {
          const enrollment = await ctx.env.data.authenticationMethods.get(
            client.tenant.id,
            stateData.authenticationMethodId,
          );

          if (enrollment && !enrollment.confirmed) {
            await ctx.env.data.authenticationMethods.update(
              client.tenant.id,
              enrollment.id,
              { confirmed: true },
            );

            logMessage(ctx, client.tenant.id, {
              type: LogTypes.MFA_ENROLLMENT_COMPLETE,
              description: "MFA TOTP enrollment completed",
              userId: loginSession.user_id,
            });
          }
        }

        // Transition from AWAITING_MFA back to AUTHENTICATED
        const currentState =
          loginSession.state || LoginSessionState.AWAITING_MFA;
        const { state: newState } = transitionLoginSession(
          currentState as LoginSessionState,
          { type: LoginSessionEventType.COMPLETE_MFA },
        );

        logMessage(ctx, client.tenant.id, {
          type: LogTypes.MFA_AUTH_SUCCESS,
          description: "MFA TOTP verification succeeded",
          userId: loginSession.user_id,
        });

        // Persist the MFA completion
        await updateLoginSessionData(
          ctx.env.data.loginSessions,
          client.tenant.id,
          state,
          {
            type: LoginSessionEventType.UPDATE_CONTEXT,
            data: {
              mfa_verified: true,
              mfa_method: "totp",
              mfa_verified_at: new Date().toISOString(),
              mfa_failed_attempts: undefined,
            },
          },
          { state: newState },
        );

        // Get user to continue the auth flow
        const user = await ctx.env.data.users.get(
          client.tenant.id,
          loginSession.user_id,
        );

        if (!user) {
          throw new Error("User not found");
        }

        // Continue the authentication flow
        const result = await createFrontChannelAuthResponse(ctx, {
          authParams: loginSession.authParams,
          user,
          client,
          loginSession,
          authConnection: loginSession.auth_connection,
        });

        return withRememberBrowserCookies(
          result,
          await rememberBrowserCookies(
            ctx,
            client,
            loginSession,
            user.user_id,
            data,
          ),
        );
      } catch {
        const errorMessage = m.unexpectedError();
        return {
          error: errorMessage,
          screen: await mfaTotpChallengeScreen({
            ...context,
            errors: { code: errorMessage },
          }),
        };
      }
    },
  },
};
