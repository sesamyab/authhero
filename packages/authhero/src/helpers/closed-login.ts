import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
  AuthParams,
} from "@authhero/adapter-interfaces";
import { Context } from "hono";
import { Bindings, Variables } from "../types";
import renderAuthIframe from "../utils/authIframe";
import { formPostResponse } from "../utils/form-post";
import { shouldUseFragment } from "../utils/response-mode";
import { safeJsonStringify } from "../routes/universal-login/sanitization-utils";

function closedLoginParams({ state }: AuthParams): Record<string, string> {
  return {
    error: "access_denied",
    error_description: "Login session closed",
    // Include the state parameter if it was present in the original request.
    ...(state && { state }),
  };
}

/**
 * Where to send the browser when a login can't go on: back to the app with an
 * error, as RFC 6749 section 4.1.2.1 describes. `undefined` when the login has
 * no redirect_uri.
 */
export function closedLoginUrl(authParams: AuthParams): string | undefined {
  if (!authParams.redirect_uri) return undefined;
  const url = new URL(authParams.redirect_uri);
  const params = closedLoginParams(authParams);
  if (
    shouldUseFragment(
      authParams.response_type ?? AuthorizationResponseType.CODE,
      authParams.response_mode,
    )
  ) {
    url.hash = new URLSearchParams(params).toString();
  } else {
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }
  }
  return url.toString();
}

/**
 * Sends the error to the app in the response mode it asked for (OpenID Connect
 * Core 3.1.2.6). `undefined` when the login has no redirect_uri.
 */
export function closedLoginResponse(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  authParams: AuthParams,
): Response | undefined {
  const { redirect_uri, response_mode } = authParams;
  const location = closedLoginUrl(authParams);
  if (!redirect_uri || !location) return undefined;

  if (response_mode === AuthorizationResponseMode.FORM_POST) {
    return formPostResponse(
      redirect_uri,
      closedLoginParams(authParams),
      new Headers(),
    );
  }
  if (response_mode === AuthorizationResponseMode.WEB_MESSAGE) {
    const { protocol, host } = new URL(redirect_uri);
    return renderAuthIframe(
      ctx,
      `${protocol}//${host}`,
      safeJsonStringify(closedLoginParams(authParams)),
    );
  }
  return ctx.redirect(location);
}
