import { afterEach, describe, expect, it, vi } from "vitest";
import { validateAuthorizationCodeAndGetUser } from "../../src/strategies/github";

type Args = Parameters<typeof validateAuthorizationCodeAndGetUser>;

const PUBLIC = "public@example.com";
const email = (address: string, primary: boolean, verified: boolean) => ({
  email: address,
  primary,
  verified,
});

/** What the login gets when GitHub answers with this profile and list. */
async function login(publicEmail: string | null, list: Response) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/user/emails")) return list;
    if (url.endsWith("/user")) {
      return Response.json({ id: 1, name: "A Person", email: publicEmail });
    }
    return Response.json({ access_token: "token", token_type: "bearer" });
  });
  const connection: Args[1] = {
    id: "github",
    name: "github",
    strategy: "github",
    created_at: "",
    updated_at: "",
    options: { client_id: "client", client_secret: "secret" },
  };
  // Only the issuer is read, for the callback URL.
  const ctx = {
    env: { ISSUER: "http://localhost:3000/" },
    var: {},
    set: () => {},
  } as unknown as Args[0];
  const user = await validateAuthorizationCodeAndGetUser(
    ctx,
    connection,
    "code",
  );
  return [user.email, user.email_verified];
}

describe("github", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports an address from the verified list as verified", async () => {
    const list = [
      email("new@example.com", true, false),
      email("old@example.com", false, true),
    ];
    expect(await login(PUBLIC, Response.json(list))).toEqual([
      "old@example.com",
      true,
    ]);
  });

  it.each([
    ["can't be read", () => new Response("", { status: 404 })],
    [
      "has no verified address",
      () => Response.json([email(PUBLIC, true, false)]),
    ],
  ])(
    "reports the public address as not verified when the list %s",
    async (_name, list) => {
      expect(await login(PUBLIC, list())).toEqual([PUBLIC, false]);
    },
  );

  it("says nothing when there is no address", async () => {
    expect(await login(null, Response.json([]))).toEqual([null, undefined]);
  });
});
