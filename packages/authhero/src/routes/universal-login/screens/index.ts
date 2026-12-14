/**
 * Built-in screens for Universal Login
 *
 * These screens are defined in code and match the existing universal login routes.
 * They can be rendered by the widget component either client-side or server-side (SSR).
 *
 * Screen IDs match the route paths under /u2:
 * - identifier: /u2/login/identifier
 * - email-otp-challenge: /u2/login/email-otp-challenge
 * - sms-otp-challenge: /u2/login/sms-otp-challenge
 * - enter-password: /u2/enter-password
 * - signup: /u2/signup
 * - forgot-password: /u2/forgot-password
 * - reset-password: /u2/reset-password
 * - impersonate: /u2/impersonate
 *
 * u2 signup creates the account directly and verifies the address afterwards
 * (see screens/signup.ts).
 */

export { identifierScreen } from "./identifier";
export { emailOtpChallengeScreen } from "./email-otp-challenge";
export { smsOtpChallengeScreen } from "./sms-otp-challenge";
export { enterPasswordScreen } from "./enter-password";
export { signupScreen } from "./signup";
export { forgotPasswordScreen } from "./forgot-password";
export { resetPasswordScreen } from "./reset-password";
export { impersonateScreen } from "./impersonate";

// Export types
export type { ScreenContext, ScreenFactory, ScreenResult } from "./types";

// Export the screen registry
export { getScreen, screenRegistry } from "./registry";

// Export i18n utilities
export {
  createTranslation,
  type TranslationMap,
  type ScreenMap,
  type Locale,
} from "../../../i18n";
