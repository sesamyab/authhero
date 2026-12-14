import { describe, it, expect } from "vitest";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { testClient } from "hono/testing";
import { getTestServer } from "../../helpers/test-server";
import { u2Screen } from "../../helpers/u2-screen";
import { getPrimaryUserByEmail } from "../../../src/helpers/users";
import { preSignupCodeState } from "../../../src/helpers/code-recipient";

describe("signup", () => {
  it("should allow a user to sign up with a verified email and set a password, linking a username-password account", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Start the OAuth authorization flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    expect(authorizeResponse.status).toBe(302);
    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) {
      throw new Error("No state found");
    }

    // A pre-signup code proves ownership of the email, as the link in the
    // signup verification email does
    const { code_id: code } = await env.data.codes.create("tenantId", {
      code_id: "123456",
      code_type: "email_verification",
      login_id: state,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      state: preSignupCodeState("foo@example.com"),
    });

    const signupGet = await u2Screen(u2App, env, "signup").$get({
      query: { state, code },
    });
    expect(signupGet.status).toBe(200);

    // foo@example.com already exists as an email (passwordless) user
    const password = "MyStr0ng#Password1";
    const signupPost = await u2Screen(u2App, env, "signup").$post({
      query: { state, code },
      form: {
        email: "foo@example.com",
        password,
        re_password: password,
      },
    });
    expect(signupPost.status).toBe(302);

    // Check that a username-password account is now linked to foo@example.com
    const user = await getPrimaryUserByEmail({
      userAdapter: env.data.users,
      email: "foo@example.com",
      tenant_id: "tenantId",
    });

    if (!user) {
      throw new Error("User not found");
    }
    expect(user.identities?.length).toBe(2);

    // The signup is logged for the created identity, not the primary user
    // it was linked to.
    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: true,
    });
    const signups = logs.filter((l) => l.type === "ss");
    expect(signups).toHaveLength(1);
    const createdIdentity = user.identities?.find(
      (identity) => identity.provider !== user.provider,
    );
    expect(signups[0]?.user_id).toBe(
      `${createdIdentity?.provider}|${createdIdentity?.user_id}`,
    );
    expect(signups[0]?.user_name).toBe("foo@example.com");
  });
});
