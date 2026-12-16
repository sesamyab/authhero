import { Context } from "hono";
import { nanoid } from "nanoid";
import { Connection } from "@authhero/adapter-interfaces";
import { generateCodeVerifier, Google } from "../oauth2-client";
import { JSONHTTPException } from "../errors/json-http-exception";
import {
  enforcedDomains,
  googleWorkspaceClaimsError,
  googleWorkspaceDomains,
  googleWorkspaceSubject,
} from "../helpers/google-workspace";
import { googleIdTokenError } from "../helpers/workspace-enforcement";
import { Bindings, Variables } from "../types";
import { idTokenSchema } from "../types/IdToken";
import { parseJWT } from "../utils/jwt";
import { logoDataUri } from "./google-oauth2";
import { getConnectionCallbackUrl } from "./index";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

export const displayName = "Google Workspace";

export const disableEmbeddedBrowsers = true;

export { logoDataUri };

export function createGoogleClient(ctx: Ctx, connection: Connection): Google {
  const { options } = connection;
  if (!options.client_id || !options.client_secret) {
    throw new Error("Missing required Google authentication parameters");
  }
  return new Google(
    options.client_id,
    options.client_secret,
    getConnectionCallbackUrl(ctx, connection),
  );
}

/**
 * The `hd` parameter only makes Google preselect accounts, the claim in the id
 * token is what is checked. It takes one domain, so with several the user
 * picks from all of the customer's accounts (`*`).
 */
export function hostedDomainHint(connection: Connection): string {
  const [first, ...rest] = googleWorkspaceDomains(connection.options);
  return first !== undefined && rest.length === 0 ? first : "*";
}

export async function getRedirect(
  ctx: Ctx,
  connection: Connection,
  loginHint?: string,
) {
  const code = nanoid();
  const codeVerifier = generateCodeVerifier();
  const authorizationUrl = await createGoogleClient(
    ctx,
    connection,
  ).createAuthorizationURL(code, codeVerifier, [
    ...new Set([
      "openid",
      "email",
      "profile",
      ...(connection.options.scope?.split(" ").filter(Boolean) ?? []),
    ]),
  ]);

  authorizationUrl.searchParams.set("hd", hostedDomainHint(connection));
  if (loginHint) {
    authorizationUrl.searchParams.set("login_hint", loginHint);
  }

  return { redirectUrl: authorizationUrl.href, code, codeVerifier };
}

export async function validateAuthorizationCodeAndGetUserWithRaw(
  ctx: Ctx,
  connection: Connection,
  code: string,
  codeVerifier?: string,
) {
  if (!codeVerifier) {
    throw new Error("Missing required authentication parameters");
  }
  const tokens = await createGoogleClient(
    ctx,
    connection,
  ).validateAuthorizationCode(code, codeVerifier);

  const idToken = parseJWT(tokens.idToken());
  if (!idToken) {
    throw new Error("Invalid ID token");
  }
  const raw: Record<string, unknown> = { ...idToken.payload };
  const claims = idTokenSchema.parse(idToken.payload);

  const refused =
    googleWorkspaceClaimsError(connection.options, raw) ??
    // The sign-in is proof for the enforced domains, so it is held to more.
    (enforcedDomains(connection.options).length > 0
      ? googleIdTokenError(raw, connection.options.client_id)
      : undefined);
  if (refused || !claims.email) {
    throw new JSONHTTPException(400, {
      error: "access_denied",
      error_description: refused,
      message: refused,
    });
  }

  const email = claims.email.toLowerCase();
  return {
    userinfo: {
      sub: googleWorkspaceSubject(connection.options, {
        id: claims.sub,
        email,
      }),
      // The id the Directory API has for the user as well. It identifies the
      // user also after a changed email.
      external_id: claims.sub,
      email,
      given_name: claims.given_name,
      family_name: claims.family_name,
      name: claims.name,
      picture: typeof raw.picture === "string" ? raw.picture : undefined,
      locale: typeof raw.locale === "string" ? raw.locale : undefined,
    },
    raw,
  };
}

export async function validateAuthorizationCodeAndGetUser(
  ctx: Ctx,
  connection: Connection,
  code: string,
  codeVerifier?: string,
) {
  const { userinfo } = await validateAuthorizationCodeAndGetUserWithRaw(
    ctx,
    connection,
    code,
    codeVerifier,
  );
  return userinfo;
}
