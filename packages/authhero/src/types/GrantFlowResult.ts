import type {
  User,
  AuthParams,
  LoginSession,
} from "@authhero/adapter-interfaces";
import type { EnrichedClient } from "../helpers/client";
import type { WorkspaceSignIn } from "../helpers/workspace-enforcement";

export interface GrantFlowResult {
  user?: User;
  client: EnrichedClient;
  refresh_token?: string;
  loginSession?: LoginSession;
  session_id?: string;
  login_id?: string;
  authParams: AuthParams;
  organization?: { id: string; name: string };
  impersonatingUser?: User; // The original user who is impersonating (RFC 8693)
  /**
   * RFC 8693 §4.1 — client acting on behalf of the user via a delegated flow
   * (e.g. token-exchange). Carries through to the access token's `act` claim
   * as `{ sub: client_id, client_id }`.
   */
  actClient?: { client_id: string };
  // OIDC Core 2.1: auth_time is required when max_age was used in authorization request
  auth_time?: number; // Unix timestamp of when the user was authenticated
  /** The connection name used for authentication (e.g., "email", "google-oauth2") */
  authConnection?: string;
  authStrategy?: { strategy: string; strategy_type: string };
  /** The Google Workspace sign-in behind the grant, when it is known to it. */
  workspaceSignIn?: WorkspaceSignIn;
  /**
   * Set when the refresh-token grant was asked for a session_transfer_token
   * (`audience=urn:{domain}:session_transfer`). The token endpoint returns
   * `token` in place of an access token; `audience` is what the request named.
   */
  session_transfer?: { token: string; audience: string };
  /**
   * Writes the grant defers until the tokens are authorized: run by
   * `issueTokensForGrant` once scopes and permissions have resolved, before
   * the tokens are minted. The refresh-token grant uses it for rotation, its
   * in-place update, session activity and the session_transfer_token, so a
   * request that is refused there leaves nothing behind. What it returns is
   * set on the grant result.
   */
  commit?: () => Promise<GrantCommitResult>;
}

export interface GrantCommitResult {
  session_transfer?: GrantFlowResult["session_transfer"];
}

export interface GrantFlowUserResult extends GrantFlowResult {
  user: User;
}
