import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { isValidRedirectUrl } from "../../../src/utils/is-valid-redirect-url";
import { getSelfCallbacks } from "../../../src/variables";

const CIMD_URL = "https://rp.example.com/cimd.json";

async function setup(client: Partial<Client> = {}) {
  const server = await getTestServer();
  await server.env.data.clients.update("tenantId", "clientId", client);
  const get = (
    path: string,
    query: Record<string, string>,
    headers: Record<string, string> = {},
  ) =>
    server.oauthApp.request(
      `${path}?${new URLSearchParams(query)}`,
      { headers },
      server.env,
    );
  const authorize = (query: Record<string, string>, headers = {}) =>
    get(
      "/authorize",
      {
        client_id: "clientId",
        state: "state",
        response_type: "code",
        ...query,
      },
      headers,
    );
  return { ...server, get, authorize };
}

const PKCE = {
  code_challenge: "9j9EiB3lkZbI7S-wVNmqwlUkUKZu6yG0GnbJUU7sotk",
  code_challenge_method: "S256",
};

describe("the port of a redirect URL", () => {
  afterEach(() => vi.restoreAllMocks());

  it("has to be registered for /authorize", async () => {
    const { authorize } = await setup({
      callbacks: ["http://localhost:3000/cb", "https://app.example.com/cb"],
    });
    for (const [redirect_uri, status] of [
      ["http://localhost:3000/cb", 302],
      ["http://localhost:9999/cb", 400],
      ["https://app.example.com:443/cb", 302],
      ["https://app.example.com:8443/cb", 400],
    ] as const) {
      const response = await authorize({ redirect_uri });
      expect(response.status, redirect_uri).toBe(status);
    }
  });

  it("keeps errors off an unregistered port when response_type is missing", async () => {
    const { get } = await setup({ callbacks: ["http://localhost:3000/cb"] });
    const query = { client_id: "clientId", state: "state" };

    const allowed = await get("/authorize", {
      ...query,
      redirect_uri: "http://localhost:3000/cb",
    });
    expect(allowed.status).toBe(302);

    const refused = await get("/authorize", {
      ...query,
      redirect_uri: "http://localhost:9999/cb",
    });
    expect(refused.status).toBe(400);
  });

  it("may be any port on a native app's loopback callback, with a code and PKCE", async () => {
    const native = await setup({
      app_type: "native",
      callbacks: ["http://127.0.0.1/cb"],
    });
    const redirect_uri = "http://127.0.0.1:51004/cb";
    expect((await native.authorize({ redirect_uri, ...PKCE })).status).toBe(
      302,
    );
    expect((await native.authorize({ redirect_uri })).status).toBe(400);
    const plain = { ...PKCE, code_challenge_method: "plain" };
    expect((await native.authorize({ redirect_uri, ...plain })).status).toBe(
      400,
    );

    const web = await setup({
      app_type: "regular_web",
      callbacks: ["http://127.0.0.1/cb"],
    });
    expect((await web.authorize({ redirect_uri, ...PKCE })).status).toBe(400);
  });

  it.each([
    ["is native", { application_type: "native" }, 302],
    ["has no application_type", {}, 302],
    ["is web", { application_type: "web" }, 400],
    [
      "has no application_type and registers a port",
      { redirect_uris: ["http://localhost:3000/callback"] },
      400,
    ],
  ])(
    "may be any port for a metadata document client only if it is a native app: %s",
    async (_, document, status) => {
      const { authorize, env } = await setup();
      await env.data.tenants.update("tenantId", {
        flags: { client_id_metadata_document_registration: true },
      });
      vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({
          client_id: CIMD_URL,
          client_name: "Example MCP Client",
          grant_types: ["authorization_code", "refresh_token"],
          redirect_uris: ["http://localhost/callback"],
          ...document,
        }),
      );

      const response = await authorize(
        {
          client_id: CIMD_URL,
          redirect_uri: "http://localhost:51004/callback",
          ...PKCE,
        },
        { "tenant-id": "tenantId" },
      );
      expect(response.status).toBe(status);
    },
  );

  it("is part of the auth server's own callbacks", async () => {
    const { authorize, env } = await setup({
      callbacks: ["https://example.com/callback"],
    });
    for (const [redirect_uri, status] of [
      ["http://localhost:3000/u/info", 302],
      ["http://localhost:3001/u/info", 400],
    ] as const) {
      const response = await authorize({ redirect_uri });
      expect(response.status, redirect_uri).toBe(status);
    }

    // On a tenant host, the port is the one the request came in on.
    const tenantCallbacks = getSelfCallbacks(env, "acme.localhost:3000");
    expect(
      isValidRedirectUrl("https://acme.localhost:3000/u/info", tenantCallbacks),
    ).toBe(true);
    expect(
      isValidRedirectUrl("https://acme.localhost/u/info", tenantCallbacks),
    ).toBe(false);
  });

  it("has to be registered for /v2/logout", async () => {
    const { get } = await setup({
      app_type: "native",
      allowed_logout_urls: [
        "http://localhost:3000/out",
        "http://localhost/out",
      ],
    });
    for (const [returnTo, status] of [
      ["http://localhost:3000/out", 302],
      ["http://localhost:80/out", 302],
      ["http://localhost:9999/out", 400],
    ] as const) {
      const response = await get("/v2/logout", {
        client_id: "clientId",
        returnTo,
      });
      expect(response.status, returnTo).toBe(status);
    }
  });

  it("has to be registered for /account", async () => {
    const { get } = await setup({ callbacks: ["http://localhost:3000/cb"] });
    for (const [redirect_url, status] of [
      ["http://localhost:3000/cb", 302],
      ["http://localhost:9999/cb", 400],
    ] as const) {
      const response = await get("/account", {
        client_id: "clientId",
        redirect_url,
      });
      expect(response.status, redirect_url).toBe(status);
    }
  });

  it("has to be registered for the way back from an unusable passwordless link", async () => {
    const { get, env } = await setup({
      callbacks: ["http://localhost:3000/cb"],
    });
    for (const [redirect_uri, kept] of [
      ["http://localhost:3000/cb", "http://localhost:3000/cb"],
      ["http://localhost:9999/cb", undefined],
    ] as const) {
      const response = await get(
        "/passwordless/verify_redirect",
        {
          client_id: "clientId",
          email: "foo@example.com",
          verification_code: "000000",
          connection: "email",
          response_type: "code",
          redirect_uri,
          scope: "openid",
          state: "state",
          nonce: "nonce",
        },
        { "tenant-id": "tenantId" },
      );
      const location = new URL(response.headers.get("location") ?? "");
      const session = await env.data.loginSessions.get(
        "tenantId",
        location.searchParams.get("state") ?? "",
      );
      expect(session, redirect_uri).not.toBeNull();
      expect(session?.authParams.redirect_uri ?? undefined).toBe(kept);
    }
  });

  it("has to be registered for a SAML assertion consumer service", async () => {
    const { samlApp, env } = await setup({
      callbacks: ["https://sp.example.com/acs"],
    });
    for (const [acs, status] of [
      ["https://sp.example.com/acs", 302],
      ["https://sp.example.com:443/acs", 302],
      ["https://sp.example.com:8443/acs", 400],
    ] as const) {
      const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_1" Version="2.0" IssueInstant="2026-01-01T00:00:00Z" AssertionConsumerServiceURL="${acs}"><saml:Issuer>https://sp.example.com</saml:Issuer></samlp:AuthnRequest>`;
      const request = deflateRawSync(Buffer.from(xml)).toString("base64");
      const response = await samlApp.request(
        `/clientId?${new URLSearchParams({ SAMLRequest: request })}`,
        { headers: { "tenant-id": "tenantId" } },
        env,
      );
      expect(response.status, acs).toBe(status);
    }
  });
});
