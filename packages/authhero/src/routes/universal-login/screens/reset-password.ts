import { RedirectException } from "../../../errors/redirect-exception";
/**
 * Reset Password screen - set new password after reset
 *
 * Corresponds to: /u/reset-password
 */

import type { UiScreen, FormNodeComponent } from "@authhero/adapter-interfaces";
import {
  LoginSessionState,
  LogTypes,
  Strategy,
} from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import bcryptjs from "bcryptjs";
import { getUsernamePasswordUser } from "../../../utils/username-password-provider";
import {
  isUserInNonInteractiveConnection,
  resolveClientDatabaseConnection,
} from "../../../helpers/database-connection-scope";
import {
  recordPasswordReset,
  recordPasswordResetCompletion,
} from "../../../authentication-flows/password";
import { isCodeForUser } from "../../../helpers/code-recipient";
import { logMessage } from "../../../helpers/logging";
import { readLoginSessionData } from "../../../state-machines/login-session-data";
import {
  canTransition,
  LoginSessionEventType,
} from "../../../state-machines/login-session";
import { canCompletePasswordReset } from "../../../state-machines/password-reset";
import { resolvePasswordConnection } from "../../../helpers/password-connection";
import {
  getPasswordPolicy,
  validatePasswordPolicy,
} from "../../../helpers/password-policy";
import { createTranslation } from "../../../i18n";
import { resolvePrimaryUser } from "../../../helpers/users";
import { localizePasswordPolicyError } from "./signup";
import type { Context } from "hono";
import type { Bindings, Variables } from "../../../types";
import type { EnrichedClient } from "../../../helpers/client";
import { LOGIN_BASE_PATH } from "../../../login-path";

/**
 * Shared helper to execute a password reset: validate code, validate policy,
 * update password, mark email verified, log, and delete code.
 */
export async function executePasswordReset(params: {
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>;
  client: EnrichedClient;
  code: string;
  password: string;
  loginSessionId: string;
  method: "code" | "link";
}): Promise<
  | { success: true }
  | {
      error: "user_not_found" | "code_expired" | "reset_failed";
      field: "code" | "password";
    }
  | { error: "password_policy"; field: "password"; policyError: unknown }
> {
  const { ctx, client, code, password, loginSessionId, method } = params;
  const { env } = ctx;

  const loginSession = await env.data.loginSessions.get(
    client.tenant.id,
    loginSessionId,
  );
  const reset = readLoginSessionData(loginSession?.state_data).passwordReset;
  if (
    !loginSession ||
    Date.parse(loginSession.expires_at) <= Date.now() ||
    !canCompletePasswordReset(reset, method) ||
    !canTransition(
      loginSession.state || LoginSessionState.PENDING,
      LoginSessionEventType.PASSWORD_RESET_COMPLETED,
      { stateData: readLoginSessionData(loginSession.state_data) },
    )
  ) {
    return { error: "code_expired", field: "code" };
  }
  const username = reset.username;

  // Get the user
  const resetConnection = resolveClientDatabaseConnection(
    client,
    loginSession.authParams.connection,
  );
  const user = await getUsernamePasswordUser({
    env,
    tenant_id: client.tenant.id,
    username,
    connection: resetConnection?.name ?? Strategy.USERNAME_PASSWORD,
  });

  if (!user) {
    return { error: "user_not_found", field: "password" };
  }

  // Find the password connection by strategy
  const { connection: connectionName, connectionId } =
    resolvePasswordConnection(
      client,
      user.connection,
      loginSession.authParams.connection,
    );

  // Users of a non-interactive connection never get a password.
  if (
    await isUserInNonInteractiveConnection(
      env.data.connections,
      client.tenant.id,
      user,
      resetConnection,
    )
  ) {
    return { error: "code_expired", field: "code" };
  }

  // Validate the reset code
  const foundCode = await env.data.codes.get(
    client.tenant.id,
    code,
    "password_reset",
  );

  if (
    !foundCode ||
    foundCode.login_id !== loginSessionId ||
    foundCode.nonce !== reset.requestId ||
    // A code from a password-change ticket is only good for the ticket's user.
    (foundCode.user_id && foundCode.user_id !== user.user_id) ||
    // An emailed code is only good for the account and address it was sent to.
    !isCodeForUser(foundCode, user) ||
    foundCode.used_at ||
    Date.parse(foundCode.expires_at) <= Date.now()
  ) {
    return { error: "code_expired", field: "code" };
  }

  // Validate password against connection policy. The code is checked first and
  // stays usable after a policy error.
  const policy = await getPasswordPolicy(
    env.data,
    client.tenant.id,
    connectionName,
  );

  try {
    await validatePasswordPolicy(policy, {
      tenantId: client.tenant.id,
      userId: user.user_id,
      newPassword: password,
      userData: [
        user,
        await resolvePrimaryUser(env.data.users, client.tenant.id, user),
      ],
      data: env.data,
    });
  } catch (policyError: unknown) {
    return { error: "password_policy", field: "password", policyError };
  }

  // Atomically claim the code so no concurrent request can reuse it
  const consumed = await env.data.codes.consume(
    client.tenant.id,
    foundCode.code_id,
  );

  if (!consumed) {
    return { error: "code_expired", field: "code" };
  }

  try {
    // Mark old password as not current (for password history)
    const existingPassword = await env.data.passwords.get(
      client.tenant.id,
      user.user_id,
    );
    if (existingPassword) {
      await env.data.passwords.update(client.tenant.id, {
        id: existingPassword.id,
        user_id: user.user_id,
        password: existingPassword.password,
        algorithm: existingPassword.algorithm,
        is_current: false,
      });
    }

    // Create new password
    await env.data.passwords.create(client.tenant.id, {
      user_id: user.user_id,
      password: await bcryptjs.hash(password, 10),
      algorithm: "bcrypt",
      is_current: true,
    });

    // An emailed code proves the address. A ticket can be delivered any way,
    // so there only its `mark_email_as_verified` flag verifies the email.
    if (!user.email_verified && !foundCode.user_id) {
      await env.data.users.update(client.tenant.id, user.user_id, {
        email_verified: true,
      });
    }

    // Clear any failed-login lockout and stamp last_password_reset.
    await recordPasswordReset(env.data, client.tenant.id, user);

    await recordPasswordResetCompletion(
      env.data,
      client.tenant.id,
      loginSessionId,
      reset.requestId,
      { authParams: { ...loginSession.authParams, username } },
    );

    // Log the successful password change. This flow never sets ctx.connection,
    // so pass the resolved connection explicitly — otherwise both connection
    // and connection_id come out empty.
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.SUCCESS_CHANGE_PASSWORD,
      description: `Password changed for ${user.email}`,
      userId: user.user_id,
      connection: connectionName,
      connection_id: connectionId,
    });

    return { success: true };
  } catch (err) {
    // Log the failure
    const errorDetails =
      err instanceof Error ? err.message : JSON.stringify(err);
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_CHANGE_PASSWORD,
      description: `Password reset failed for ${user.email}: ${errorDetails}`,
      userId: user.user_id,
    });

    return { error: "reset_failed", field: "password" };
  }
}

/**
 * Create the reset-password screen
 */
export async function resetPasswordScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const { branding, state, errors, messages, customText, routePrefix } =
    context;

  // Initialize i18n with locale and custom text overrides
  const locale = context.language || "en";
  const { m } = createTranslation(
    "reset-password",
    "reset-password",
    locale,
    customText,
  );

  const components: FormNodeComponent[] = [
    // New password input
    {
      id: "password",
      type: "PASSWORD",
      category: "FIELD",
      visible: true,
      label: m.passwordLabel(),
      config: {
        autocomplete: "new-password",
        placeholder: m.passwordPlaceholder(),
        show_toggle: true,
      },
      required: true,
      sensitive: true,
      order: 0,
      messages: errors?.password
        ? [{ text: errors.password, type: "error" as const }]
        : undefined,
    },
    // Confirm password input
    {
      id: "confirm_password",
      type: "PASSWORD",
      category: "FIELD",
      visible: true,
      label: m.confirmPasswordLabel(),
      config: {
        autocomplete: "new-password",
        placeholder: m.confirmPasswordPlaceholder(),
      },
      required: true,
      sensitive: true,
      order: 1,
      messages: errors?.confirm_password
        ? [{ text: errors.confirm_password, type: "error" as const }]
        : undefined,
    },
    // Submit button
    {
      id: "submit",
      type: "NEXT_BUTTON",
      category: "BLOCK",
      visible: true,
      config: {
        text: m.buttonText(),
      },
      order: 2,
    },
  ];

  const screen: UiScreen = {
    name: "reset-password",
    // Action points to HTML endpoint for no-JS fallback
    action: `${routePrefix}/reset-password?state=${encodeURIComponent(state)}${context.data?.code ? `&code=${encodeURIComponent(String(context.data.code))}` : ""}`,
    method: "POST",
    title: m.title(),
    description: m.description(),
    components,
    messages: messages?.map((msg) => ({ text: msg.text, type: msg.type })),
  };

  return {
    screen,
    branding,
  };
}

/**
 * Screen definition for the reset-password screen
 */
export const resetPasswordScreenDefinition: ScreenDefinition = {
  id: "reset-password",
  name: "Reset Password",
  description: "Set new password screen",
  handler: {
    get: async (context) => {
      const session = await context.ctx.env.data.loginSessions.get(
        context.tenant.id,
        context.state,
      );
      if (
        !canCompletePasswordReset(
          readLoginSessionData(session?.state_data).passwordReset,
          "link",
        )
      ) {
        throw new RedirectException(
          `${context.routePrefix ?? LOGIN_BASE_PATH}/reset-password/request?state=${encodeURIComponent(context.state)}`,
        );
      }
      return resetPasswordScreen(context);
    },
    post: async (context, data) => {
      const { ctx, client, state } = context;
      const { env } = ctx;

      const password = (data.password as string)?.trim();
      const confirmPassword = (data.confirm_password as string)?.trim();

      // Initialize i18n for messages
      const locale = context.language || "en";
      const { m } = createTranslation(
        "reset-password",
        "reset-password",
        locale,
        context.customText,
      );

      // Validate password is provided
      if (!password) {
        const errorMessage = m.noPassword();
        return {
          error: errorMessage,
          screen: await resetPasswordScreen({
            ...context,
            errors: { password: errorMessage },
          }),
        };
      }

      // Validate passwords match
      if (password !== confirmPassword) {
        const errorMessage = m.passwordsDidntMatch();
        return {
          error: errorMessage,
          screen: await resetPasswordScreen({
            ...context,
            errors: { confirm_password: errorMessage },
          }),
        };
      }

      // The active reset request owns the account being reset.
      const loginSession = await env.data.loginSessions.get(
        client.tenant.id,
        state,
      );

      if (!loginSession) {
        const errorMessage = m.sessionExpired();
        return {
          error: errorMessage,
          screen: await resetPasswordScreen({
            ...context,
            errors: { password: errorMessage },
          }),
        };
      }

      // Validate the reset code is present
      const codeParam = context.data?.code as string | undefined;
      if (!codeParam) {
        const errorMessage = m.codeExpired();
        return {
          error: errorMessage,
          screen: await resetPasswordScreen({
            ...context,
            errors: { password: errorMessage },
          }),
        };
      }

      const result = await executePasswordReset({
        ctx,
        client,
        code: codeParam,
        password,
        loginSessionId: state,
        method: "link",
      });

      if ("success" in result) {
        // Send the user straight to the password step: they just set a
        // password, so don't let the identifier screen pick an OTP strategy.
        const redirectUrl = `${context.routePrefix}/enter-password?state=${encodeURIComponent(state)}`;
        return { redirect: redirectUrl };
      }

      const errorMessage =
        result.error === "code_expired"
          ? m.codeExpired()
          : result.error === "password_policy"
            ? localizePasswordPolicyError(
                result.policyError,
                locale,
                context.customText,
              )
            : m.failed();

      return {
        error: errorMessage,
        screen: await resetPasswordScreen({
          ...context,
          errors: { [result.field]: errorMessage },
        }),
      };
    },
  },
};
