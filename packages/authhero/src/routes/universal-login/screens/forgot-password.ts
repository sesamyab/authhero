/**
 * Forgot Password screen - initiate password reset
 *
 * Corresponds to: /u/reset-password/request
 */

import type { UiScreen, FormNodeComponent } from "@authhero/adapter-interfaces";
import type { ScreenContext, ScreenResult, ScreenDefinition } from "./types";
import { getLoginPath } from "./types";
import { createTranslation } from "../../../i18n";
import { requestPasswordReset } from "../../../authentication-flows/password";
import { resetPasswordCodeScreen } from "./reset-password-code";
import { resolveClientDatabaseConnection } from "../../../helpers/database-connection-scope";
import { LOGIN_BASE_PATH } from "../../../login-path";

/**
 * Create the forgot-password screen
 */
export async function forgotPasswordScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const {
    branding,
    state,
    prefill,
    errors,
    messages,
    customText,
    routePrefix = LOGIN_BASE_PATH,
  } = context;

  // Initialize i18n with locale and custom text overrides
  const locale = context.language || "en";
  const { m } = createTranslation(
    "reset-password",
    "reset-password",
    locale,
    customText,
  );

  const components: FormNodeComponent[] = [
    // Info text
    {
      id: "info",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: m.description(),
      },
      order: 0,
    },
    // Email input
    {
      id: "email",
      type: "EMAIL",
      category: "FIELD",
      visible: true,
      label: m.emailPlaceholder(),
      config: {
        placeholder: m.emailPlaceholder(),
      },
      required: true,
      order: 1,
      messages: errors?.email
        ? [{ text: errors.email, type: "error" as const }]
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

  // Pre-fill email if provided
  if (prefill?.email) {
    const emailComponent = components.find((c) => c.id === "email");
    if (emailComponent && "config" in emailComponent) {
      (emailComponent.config as Record<string, unknown>).default_value =
        prefill.email;
    }
  }

  const screen: UiScreen = {
    name: "forgot-password",
    // Action points to HTML endpoint for no-JS fallback
    action: `${routePrefix}/reset-password/request?state=${encodeURIComponent(state)}`,
    method: "POST",
    title: m.title(),
    components,
    messages: messages?.map((msg) => ({ text: msg.text, type: msg.type })),
    links: [
      {
        id: "back",
        text: m.backToLoginText(),
        href: `${await getLoginPath(context)}?state=${encodeURIComponent(state)}`,
      },
    ],
  };

  return {
    screen,
    branding,
  };
}

/**
 * Screen definition for the forgot-password screen
 */
/**
 * Create the forgot-password success screen (email sent confirmation)
 */
async function forgotPasswordSentScreen(
  context: ScreenContext,
): Promise<ScreenResult> {
  const { branding, state, customText } = context;

  const locale = context.language || "en";
  const { m } = createTranslation(
    "reset-password",
    "reset-password",
    locale,
    customText,
  );

  const components: FormNodeComponent[] = [
    {
      id: "info",
      type: "RICH_TEXT",
      category: "BLOCK",
      visible: true,
      config: {
        content: m.successDescription(),
      },
      order: 0,
    },
  ];

  const screen: UiScreen = {
    name: "forgot-password",
    action: "",
    method: "GET",
    title: m.successTitle(),
    components,
    links: [
      {
        id: "back",
        text: m.backToLoginText(),
        href: `${await getLoginPath(context)}?state=${encodeURIComponent(state)}`,
      },
    ],
  };

  return {
    screen,
    branding,
  };
}

export const forgotPasswordScreenDefinition: ScreenDefinition = {
  id: "forgot-password",
  name: "Forgot Password",
  description: "Password reset request screen",
  handler: {
    get: forgotPasswordScreen,
    post: async (context, data) => {
      const { ctx, client, state, customText } = context;

      const locale = context.language || "en";
      const { m } = createTranslation(
        "reset-password",
        "reset-password",
        locale,
        customText,
      );

      // Lowercased to match the identifier / login / signup screens. Without
      // it a mixed-case entry misses the existing account in
      // `requestPasswordReset` and lazily creates a duplicate user carrying
      // the mixed-case email.
      const email = (data.email as string)?.toLowerCase()?.trim();

      if (!email) {
        const errorMsg = m["no-email"]();
        return {
          error: errorMsg,
          screen: await forgotPasswordScreen({
            ...context,
            errors: { email: errorMsg },
          }),
        };
      }

      // Check the connection's verification_method. In the u2 flow we default
      // to "code" when unset, so the user stays on-page instead of relying on
      // an emailed link.
      const passwordConnection = resolveClientDatabaseConnection(
        context.client,
        context.ctx.var.loginSession?.authParams.connection,
      );
      const verificationMethod =
        passwordConnection?.options?.attributes?.email?.verification_method ??
        "code";

      await requestPasswordReset(
        ctx,
        client,
        email,
        state,
        verificationMethod,
        context.routePrefix ?? LOGIN_BASE_PATH,
      );

      if (verificationMethod === "code") {
        return {
          screen: await resetPasswordCodeScreen({
            ...context,
            data: { ...context.data, email },
          }),
        };
      }

      return {
        screen: await forgotPasswordSentScreen(context),
      };
    },
  },
};
