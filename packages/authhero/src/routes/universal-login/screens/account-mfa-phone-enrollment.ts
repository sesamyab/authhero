import { updateLoginSessionData } from "../../../state-machines/login-session-data";
import { LoginSessionEventType } from "../../../state-machines/login-session";
/**
 * Account MFA Phone Enrollment screen - enroll SMS MFA from account settings
 *
 * Corresponds to: /u/account/security/phone-enrollment
 */

import type { UiScreen, FormNodeComponent } from "@authhero/adapter-interfaces";
import { LogTypes } from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import { resolveAccountUser } from "./account-helpers";
import { escapeHtml } from "../sanitization-utils";
import { sendMfaOtp, verifyMfaOtp } from "../../../authentication-flows/mfa";
import {
  checkMfaAttemptAllowed,
  isMfaLockedOut,
  MfaSmsRateLimitError,
  recordMfaFailure,
} from "../../../authentication-flows/mfa-attempts";
import { logMessage } from "../../../helpers/logging";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import type { CountryCode } from "libphonenumber-js";
import { createTranslation } from "../../../i18n";
import { LOGIN_BASE_PATH } from "../../../login-path";

function getTranslation(context: ScreenContext) {
  return createTranslation(
    "common",
    "account-mfa-phone-enrollment",
    context.language || "en",
    context.customText,
  );
}

/**
 * Render the phone number input screen (step 1)
 */
function phoneInputScreen(context: ScreenContext): ScreenResult {
  const {
    branding,
    state,
    errors,
    messages,
    routePrefix = LOGIN_BASE_PATH,
  } = context;
  const { m } = getTranslation(context);
  const stateParam = encodeURIComponent(state);

  const components: FormNodeComponent[] = [
    {
      id: "action",
      type: "TEXT",
      category: "FIELD",
      visible: false,
      config: { default_value: "submit_phone" },
      required: false,
      order: 0,
    },
    {
      id: "phone_number",
      type: "TEL",
      category: "FIELD",
      visible: true,
      label: m.phoneLabel(),
      config: {
        placeholder: "+1 (555) 000-0000",
        default_country: context.ctx.get("countryCode") || "US",
      },
      required: true,
      order: 1,
      messages: errors?.phone_number
        ? [{ text: errors.phone_number, type: "error" as const }]
        : undefined,
    },
    {
      id: "submit",
      type: "NEXT_BUTTON",
      category: "BLOCK",
      visible: true,
      config: {
        text: m.sendCodeButtonText(),
      },
      order: 2,
    },
  ];

  const screen: UiScreen = {
    name: "account-mfa-phone-enrollment",
    action: `${routePrefix}/account/security/phone-enrollment?state=${stateParam}`,
    method: "POST",
    title: m.title(),
    description: m.description(),
    components,
    links: [
      {
        id: "back-to-security",
        text: m.backToSecurityText(),
        href: `${routePrefix}/account/security?state=${stateParam}`,
      },
    ],
    messages,
  };

  return { screen, branding };
}

/**
 * Render the verification code input screen (step 2)
 */
function codeInputScreen(
  context: ScreenContext,
  maskedPhone: string | undefined,
): ScreenResult {
  const {
    branding,
    state,
    errors,
    messages,
    routePrefix = LOGIN_BASE_PATH,
  } = context;
  const { m } = getTranslation(context);

  // Translate with a placeholder token so the masked number can be wrapped
  // in <strong> after the (possibly custom) text has been escaped.
  const phoneToken = "__PHONE_NUMBER__";
  const phoneInfoHtml = maskedPhone
    ? escapeHtml(m.codeSentText({ phoneNumber: phoneToken })).replace(
        phoneToken,
        `<strong>${escapeHtml(maskedPhone)}</strong>`,
      )
    : escapeHtml(m.codeSentToYourPhoneText());
  const stateParam = encodeURIComponent(state);

  const components: FormNodeComponent[] = [
    {
      id: "action",
      type: "TEXT",
      category: "FIELD",
      visible: false,
      config: { default_value: "verify_code" },
      required: false,
      order: 0,
    },
    {
      id: "phone-info",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: `<p style="text-align:center;color:#6b7280">${phoneInfoHtml}</p>`,
      },
      order: 1,
    },
    {
      id: "code",
      type: "CODE",
      category: "FIELD",
      visible: true,
      label: m.codeLabel(),
      config: {
        length: 6,
        mode: "numeric",
      },
      required: true,
      order: 2,
      messages: errors?.code
        ? [{ text: errors.code, type: "error" as const }]
        : undefined,
    },
    {
      id: "submit",
      type: "NEXT_BUTTON",
      category: "BLOCK",
      visible: true,
      config: {
        text: m.verifyButtonText(),
      },
      order: 3,
    },
  ];

  const screen: UiScreen = {
    name: "account-mfa-phone-enrollment",
    action: `${routePrefix}/account/security/phone-enrollment?state=${stateParam}`,
    method: "POST",
    title: m.verifyTitle(),
    description: m.verifyDescription(),
    components,
    links: [
      {
        id: "back-to-security",
        text: m.backToSecurityText(),
        href: `${routePrefix}/account/security?state=${stateParam}`,
      },
    ],
    messages,
  };

  return { screen, branding };
}

/**
 * Mask a phone number for display (e.g., +1 (555) 000-0000 → +1 (***) ***-0000)
 */
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length > 4) {
    return phone.slice(0, 4) + "*".repeat(phone.length - 6) + phone.slice(-2);
  }
  return phone;
}

/**
 * Screen definition for account MFA phone enrollment
 */
export const accountMfaPhoneEnrollmentScreenDefinition: ScreenDefinition = {
  id: "account-mfa-phone-enrollment",
  name: "Account MFA Phone Enrollment",
  description: "Enroll SMS MFA from account settings",
  handler: {
    get: (context) => {
      return Promise.resolve(phoneInputScreen(context));
    },
    post: async (context, data) => {
      const { ctx, tenant, client, state } = context;
      const { user } = await resolveAccountUser(context);
      const { m } = getTranslation(context);
      const action = data.action as string;

      // --- Step 1: Submit phone number and send OTP ---
      if (action === "submit_phone") {
        const phoneNumber = (data.phone_number as string)?.trim();

        if (!phoneNumber) {
          return {
            error: m.noPhoneText(),
            screen: phoneInputScreen({
              ...context,
              errors: { phone_number: m.noPhoneText() },
            }),
          };
        }

        // Normalize phone number to E.164 format
        const defaultCountry = (ctx.get("countryCode") || "US") as CountryCode;
        const parsed = parsePhoneNumberFromString(phoneNumber, {
          defaultCountry,
        });
        if (!parsed || !parsed.isValid()) {
          return {
            error: m.invalidPhoneText(),
            screen: phoneInputScreen({
              ...context,
              errors: { phone_number: m.invalidPhoneText() },
            }),
          };
        }
        const normalizedPhone = parsed.number; // E.164 format

        const loginSession = await ctx.env.data.loginSessions.get(
          tenant.id,
          state,
        );
        if (!loginSession) {
          const routePrefix = context.routePrefix || LOGIN_BASE_PATH;
          return {
            redirect: `${routePrefix}/account/security?state=${encodeURIComponent(state)}`,
          };
        }

        if (isMfaLockedOut(loginSession)) {
          return {
            error: m.tooManyFailuresText(),
            screen: phoneInputScreen({
              ...context,
              errors: { phone_number: m.tooManyFailuresText() },
            }),
          };
        }

        try {
          logMessage(ctx, tenant.id, {
            type: LogTypes.MFA_ENROLL_STARTED,
            description: "MFA phone enrollment started from account settings",
            userId: user.user_id,
          });

          // Create an unconfirmed enrollment
          const enrollment = await ctx.env.data.authenticationMethods.create(
            tenant.id,
            {
              user_id: user.user_id,
              type: "phone",
              phone_number: normalizedPhone,
              confirmed: false,
            },
          );

          // Store enrollment ID and phone in state_data
          const stateData = loginSession.state_data
            ? JSON.parse(loginSession.state_data)
            : {};
          await updateLoginSessionData(
            ctx.env.data.loginSessions,
            tenant.id,
            state,
            {
              type: LoginSessionEventType.UPDATE_CONTEXT,
              data: {
                authenticationMethodId: enrollment.id,
                phoneNumber: normalizedPhone,
              },
            },
            {},
          );

          // Send OTP
          try {
            await sendMfaOtp(
              ctx,
              client,
              loginSession,
              normalizedPhone,
              user.user_id,
              "otp_enroll",
            );
          } catch (otpErr) {
            // Roll back enrollment
            await ctx.env.data.authenticationMethods.remove(
              tenant.id,
              enrollment.id,
            );
            await updateLoginSessionData(
              ctx.env.data.loginSessions,
              tenant.id,
              state,
              {
                type: LoginSessionEventType.UPDATE_CONTEXT,
                data: {
                  authenticationMethodId: stateData.authenticationMethodId,
                  phoneNumber: stateData.phoneNumber,
                },
              },
              {},
            );
            throw otpErr;
          }

          return {
            screen: codeInputScreen(context, maskPhone(normalizedPhone)),
          };
        } catch (err) {
          logMessage(ctx, tenant.id, {
            type: LogTypes.MFA_ENROLLMENT_FAILED,
            description: `MFA phone enrollment failed: ${err instanceof Error ? err.message : String(err)}`,
            userId: user.user_id,
          });
          const errorText =
            err instanceof MfaSmsRateLimitError
              ? m.tooManySmsText()
              : m.sendCodeFailedText();
          return {
            error: errorText,
            screen: phoneInputScreen({
              ...context,
              errors: { phone_number: errorText },
            }),
          };
        }
      }

      // --- Step 2: Verify OTP code ---
      if (action === "verify_code") {
        const code = (data.code as string)?.trim();

        const loginSession = await ctx.env.data.loginSessions.get(
          tenant.id,
          state,
        );
        const stateData = loginSession?.state_data
          ? JSON.parse(loginSession.state_data)
          : {};
        const phoneNumber = stateData.phoneNumber as string | undefined;
        const masked = phoneNumber ? maskPhone(phoneNumber) : undefined;

        if (!code) {
          return {
            error: m.noCodeText(),
            screen: codeInputScreen(
              {
                ...context,
                errors: { code: m.noCodeText() },
              },
              masked,
            ),
          };
        }

        if (!loginSession) {
          const routePrefix = context.routePrefix || LOGIN_BASE_PATH;
          return {
            redirect: `${routePrefix}/account/security?state=${encodeURIComponent(state)}`,
          };
        }

        const tooManyFailures = () => ({
          error: m.tooManyFailuresText(),
          screen: codeInputScreen(
            {
              ...context,
              errors: { code: m.tooManyFailuresText() },
            },
            masked,
          ),
        });

        if (
          !(await checkMfaAttemptAllowed(
            ctx,
            tenant.id,
            loginSession,
            user.user_id,
          ))
        ) {
          return tooManyFailures();
        }

        const valid = await verifyMfaOtp(ctx, tenant.id, loginSession.id, code);

        if (!valid) {
          logMessage(ctx, tenant.id, {
            type: LogTypes.MFA_AUTH_FAILED,
            description:
              "MFA phone enrollment verification failed - invalid code",
            userId: user.user_id,
          });
          const { lockedOut } = await recordMfaFailure(
            ctx,
            tenant.id,
            loginSession.id,
            user.user_id,
          );
          if (lockedOut) {
            return tooManyFailures();
          }
          return {
            error: m.invalidCodeText(),
            screen: codeInputScreen(
              {
                ...context,
                errors: { code: m.invalidCodeText() },
              },
              masked,
            ),
          };
        }

        // Confirm the enrollment
        if (!stateData.authenticationMethodId) {
          logMessage(ctx, tenant.id, {
            type: LogTypes.MFA_ENROLLMENT_FAILED,
            description:
              "MFA phone enrollment failed: missing authenticationMethodId in session state",
            userId: user.user_id,
          });
          return {
            error: m.sessionInvalidText(),
            screen: phoneInputScreen({
              ...context,
              errors: { phone_number: m.sessionInvalidText() },
            }),
          };
        }

        await ctx.env.data.authenticationMethods.update(
          tenant.id,
          stateData.authenticationMethodId,
          { confirmed: true },
        );

        logMessage(ctx, tenant.id, {
          type: LogTypes.MFA_ENROLLMENT_COMPLETE,
          description: "MFA phone enrollment completed from account settings",
          userId: user.user_id,
        });

        // Clean up state_data
        await updateLoginSessionData(
          ctx.env.data.loginSessions,
          tenant.id,
          state,
          {
            type: LoginSessionEventType.UPDATE_CONTEXT,
            data: {
              authenticationMethodId: undefined,
              phoneNumber: undefined,
              mfa_failed_attempts: undefined,
            },
          },
          {},
        );

        // Redirect back to security settings
        const routePrefix = context.routePrefix || LOGIN_BASE_PATH;
        return {
          redirect: `${routePrefix}/account/security?state=${encodeURIComponent(state)}`,
        };
      }

      // Default: show phone input
      return {
        screen: phoneInputScreen(context),
      };
    },
  },
};
