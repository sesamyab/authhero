import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
} from "@authhero/adapter-interfaces";

/** Whether a redirect back to the app has its parameters in the fragment. */
export function shouldUseFragment(
  response_type: AuthorizationResponseType,
  response_mode?: AuthorizationResponseMode,
): boolean {
  if (response_mode === AuthorizationResponseMode.QUERY) return false;
  if (response_mode === AuthorizationResponseMode.FRAGMENT) return true;
  return response_type !== AuthorizationResponseType.CODE;
}
