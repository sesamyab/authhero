import { readLoginSessionData } from "../state-machines/login-session";
import { LOGIN_BASE_PATH } from "../login-path";

/** The screens `GET /account` can open, from its `screen_hint`. */
export type AccountScreenHint =
  | "account"
  | "change-email"
  | "change-phone"
  | "change-password";

/** The universal-login path that opens an account screen. */
export function accountScreenPath(screen: AccountScreenHint): string {
  return screen === "change-email"
    ? `${LOGIN_BASE_PATH}/account/change-email`
    : `${LOGIN_BASE_PATH}/account`;
}

/**
 * The account screen a `GET /account` login session should open, or undefined
 * for any other login session.
 *
 * Such a session is not an OAuth request. When the user has no session it
 * sends them to log in first, and once they have, login completion
 * (createFrontChannelAuthResponse) opens this screen instead of answering the
 * client's redirect_url, which the account screens use as their way back.
 */
export function accountLoginSessionScreen(
  stateDataJson?: string | null,
): AccountScreenHint | undefined {
  return readLoginSessionData(stateDataJson).account?.screen;
}
