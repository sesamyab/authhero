import { afterEach, describe, expect, it, vi } from "vitest";
import { validateAuthorizationCodeAndGetUser } from "../../src/strategies/apple";

type Args = Parameters<typeof validateAuthorizationCodeAndGetUser>;

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

async function applePrivateKey() {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const key = await crypto.subtle.exportKey("pkcs8", privateKey);
  return Buffer.from(key).toString("base64");
}

describe("apple", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([true, false, "true", "false", undefined])(
    "passes on email_verified as Apple sent it (%j)",
    async (email_verified) => {
      const idToken = [
        encode({ alg: "RS256", typ: "JWT" }),
        encode({
          iss: "https://appleid.apple.com",
          aud: "client",
          sub: "sub",
          iat: 1,
          exp: 2,
          email: "person@example.com",
          email_verified,
        }),
        "AA",
      ].join(".");
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          access_token: "token",
          token_type: "Bearer",
          id_token: idToken,
        }),
      );
      const connection: Args[1] = {
        id: "apple",
        name: "apple",
        strategy: "apple",
        created_at: "",
        updated_at: "",
        options: {
          client_id: "client",
          team_id: "team",
          kid: "kid",
          app_secret: await applePrivateKey(),
        },
      };
      // Only the issuer is read, for the callback URL.
      const ctx = {
        env: { ISSUER: "http://localhost:3000/" },
        var: {},
      } as unknown as Args[0];

      const user = await validateAuthorizationCodeAndGetUser(
        ctx,
        connection,
        "code",
      );

      expect(user).toMatchObject({ sub: "sub", email: "person@example.com" });
      expect(user.email_verified).toBe(email_verified);
    },
  );
});
