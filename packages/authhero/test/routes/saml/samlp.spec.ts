import { describe, it, expect, vi } from "vitest";
import { testClient } from "hono/testing";
import { deflateRawSync } from "node:zlib";
import { X509Certificate } from "@peculiar/x509";
import { getTestServer } from "../../helpers/test-server";
import { createX509Certificate } from "../../../src/utils/encryption";

function encodeSamlRequest(xml: string): string {
  // SAML HTTP Redirect binding compresses the AuthnRequest with raw-deflate
  // before base64-encoding. parseSamlRequestQuery uses DecompressionStream
  // ("deflate-raw"), which expects the same format.
  return deflateRawSync(Buffer.from(xml, "utf8")).toString("base64");
}

function buildSamlRequest(opts: {
  id?: string;
  issuer: string;
  destination?: string;
  assertionConsumerServiceURL?: string;
}): string {
  const id = opts.id ?? "_abc123";
  const destination =
    opts.destination ?? "http://localhost:3000/samlp/clientId";
  const acsAttr = opts.assertionConsumerServiceURL
    ? ` AssertionConsumerServiceURL="${opts.assertionConsumerServiceURL}"`
    : "";
  const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="2026-01-01T00:00:00Z" Destination="${destination}"${acsAttr}><saml:Issuer>${opts.issuer}</saml:Issuer></samlp:AuthnRequest>`;
  return encodeSamlRequest(xml);
}

interface ErrorBody {
  error?: string;
  error_description?: string;
  message?: string;
}

describe("/samlp/{client_id} — SP-initiated SAML AuthnRequest", () => {
  it("rejects an AssertionConsumerServiceURL that isn't in the client's callbacks", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const samlRequest = buildSamlRequest({
      issuer: "https://attacker.example/sp",
      assertionConsumerServiceURL: "https://attacker.example/acs",
    });

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: samlRequest },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as ErrorBody;
    expect(body.error_description).toMatch(
      /AssertionConsumerServiceURL is not in the client's allowed callbacks/,
    );
  });

  it("rejects a SAMLRequest with no AssertionConsumerServiceURL", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const samlRequest = buildSamlRequest({
      id: "_no_acs",
      issuer: "https://sp.example/sp",
      // no assertionConsumerServiceURL
    });

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: samlRequest },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as ErrorBody;
    expect(body.error_description).toMatch(
      /AssertionConsumerServiceURL is required/,
    );
  });

  it("accepts an AssertionConsumerServiceURL that matches a registered callback (302 → login)", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    // Test fixture's `clientId` has callbacks including https://example.com/callback
    const samlRequest = buildSamlRequest({
      issuer: "https://sp.example/sp",
      assertionConsumerServiceURL: "https://example.com/callback",
    });

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: samlRequest },
    });

    // 302 to the universal login identifier screen.
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(
      /^\/u\/login\/identifier\?state=/,
    );
  });

  it("redirects to the /u2 login for a tenant without a login version flag", async () => {
    const { samlApp, env } = await getTestServer();
    await env.data.tenants.update("tenantId", { flags: {} });
    await env.data.promptSettings.set("tenantId", { identifier_first: true });
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildSamlRequest({
          issuer: "https://sp.example/sp",
          assertionConsumerServiceURL: "https://example.com/callback",
        }),
      },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(
      /^\/u2\/login\/identifier\?state=/,
    );
  });

  it("redirects to the combined /u2 login when identifier_first is off", async () => {
    const { samlApp, env } = await getTestServer();
    await env.data.tenants.update("tenantId", { flags: {} });
    await env.data.promptSettings.set("tenantId", { identifier_first: false });
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildSamlRequest({
          issuer: "https://sp.example/sp",
          assertionConsumerServiceURL: "https://example.com/callback",
        }),
      },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/^\/u2\/login\?state=/);
  });

  it("logs the AuthnRequest entry with the login session id", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildSamlRequest({
          id: "_logged",
          issuer: "https://sp.example/sp",
          assertionConsumerServiceURL: "https://example.com/callback",
        }),
      },
    });
    expect(response.status).toBe(302);
    const stateId = new URL(
      response.headers.get("location")!,
      "http://localhost",
    ).searchParams.get("state");

    await vi.waitFor(async () => {
      const { logs } = await env.data.logs.list("tenantId", {
        page: 0,
        per_page: 50,
        include_totals: true,
      });
      const entry = logs.find(
        (l) => l.description === "SAML authentication request received",
      );
      expect(entry).toBeDefined();
      expect(entry!.type).toBe("i");
      expect(entry!.details?.login_session_id).toBe(stateId);
      expect(entry!.details?.request_id).toBe("_logged");
      expect(entry!.details?.acs_url).toBe("https://example.com/callback");
    });
  });

  it("tags the Universal Login logs that follow with the same login session id", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildSamlRequest({
          issuer: "https://sp.example/sp",
          assertionConsumerServiceURL: "https://example.com/callback",
        }),
      },
    });
    const state = new URL(
      response.headers.get("location")!,
      "http://localhost",
    ).searchParams.get("state")!;

    // Any log written while a /u/* route has resolved the session carries it.
    const { logMessage } = await import("../../../src/helpers/logging");
    const loginSession = await env.data.loginSessions.get("tenantId", state);
    await logMessage(
      {
        env,
        var: { loginSession, client_id: "clientId", ip: "", useragent: "" },
        set: () => {},
        req: {
          method: "POST",
          path: "/u/login/identifier",
          queries: () => ({}),
          raw: { headers: new Headers() },
        },
      } as any,
      "tenantId",
      { type: "i", description: "flow-step", waitForCompletion: true },
    );

    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 50,
      include_totals: true,
    });
    const entry = logs.find(
      (l) => l.description === "SAML authentication request received",
    );
    const step = logs.find((l) => l.description === "flow-step");
    expect(entry?.details?.login_session_id).toBe(state);
    expect(step?.details?.login_session_id).toBe(state);
  });

  it("logs a failed login when the SAMLRequest cannot be parsed, without changing the failure", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: "not-a-valid-request" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);

    await vi.waitFor(async () => {
      const { logs } = await env.data.logs.list("tenantId", {
        page: 0,
        per_page: 50,
        include_totals: true,
      });
      const entry = logs.find((l) => l.type === "f");
      expect(entry?.description).toBe("SAML: SAMLRequest could not be parsed");
      expect(entry?.details?.reason).toBe("SAMLRequest could not be parsed");
    });
  });

  it("logs a failed login when the ACS URL is not allowed, without changing the 400", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildSamlRequest({
          issuer: "https://attacker.example/sp",
          assertionConsumerServiceURL: "https://attacker.example/acs",
        }),
      },
    });
    expect(response.status).toBe(400);

    await vi.waitFor(async () => {
      const { logs } = await env.data.logs.list("tenantId", {
        page: 0,
        per_page: 50,
        include_totals: true,
      });
      const entry = logs.find((l) => l.type === "f");
      expect(entry?.description).toMatch(/SAML: AssertionConsumerServiceURL/);
    });
  });

  it("rejects an unsigned request when the client has require_signed_requests enabled", async () => {
    const { samlApp, env } = await getTestServer();

    // Add the addon flag to the fixture client
    await env.data.clients.update("tenantId", "clientId", {
      addons: {
        samlp: { require_signed_requests: true },
      },
    });

    const client = testClient(samlApp, env);

    const samlRequest = buildSamlRequest({
      issuer: "https://sp.example/sp",
      assertionConsumerServiceURL: "https://example.com/callback",
    });

    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: samlRequest },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as ErrorBody;
    expect(body.error_description).toMatch(/signature verification/);
  });

  it("rejects a request with a Signature param when require_signed_requests is enabled (verification not implemented)", async () => {
    const { samlApp, env } = await getTestServer();

    await env.data.clients.update("tenantId", "clientId", {
      addons: {
        samlp: { require_signed_requests: true },
      },
    });

    const client = testClient(samlApp, env);

    const samlRequest = buildSamlRequest({
      issuer: "https://sp.example/sp",
      assertionConsumerServiceURL: "https://example.com/callback",
    });

    // Attacker supplies a Signature value but no verification is performed —
    // server must still fail closed rather than treat mere presence as proof.
    const response = await client[":client_id"].$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: samlRequest,
        SigAlg: "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
        Signature: "not-a-real-signature",
      },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as ErrorBody;
    expect(body.error_description).toMatch(/signature verification/);
  });
});

describe("/samlp/metadata/{client_id}", () => {
  it("publishes a staged certificate alongside the one currently signing", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const live = await createX509Certificate({ name: "CN=live" });
    await env.data.keys.create({
      ...live,
      type: "saml_encryption",
      current_since: new Date(Date.now() - 60_000).toISOString(),
    });

    // Staged: published now so a service provider can be given it, but not
    // signing anything until its activation date.
    const staged = await createX509Certificate({ name: "CN=staged" });
    await env.data.keys.create({
      ...staged,
      type: "saml_encryption",
      current_since: new Date(
        Date.now() + 7 * 24 * 60 * 60 * 1000,
      ).toISOString(),
    });

    const response = await client.metadata[":client_id"].$get({
      param: { client_id: "clientId" },
    });
    expect(response.status).toBe(200);

    const metadata = await response.text();
    for (const key of [live, staged]) {
      expect(metadata).toContain(
        new X509Certificate(key.cert).toString("base64"),
      );
    }
  });

  it("omits a revoked certificate", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const live = await createX509Certificate({ name: "CN=live" });
    await env.data.keys.create({ ...live, type: "saml_encryption" });

    const retired = await createX509Certificate({ name: "CN=retired" });
    await env.data.keys.create({
      ...retired,
      type: "saml_encryption",
      revoked_at: new Date(Date.now() - 60_000).toISOString(),
    });

    const response = await client.metadata[":client_id"].$get({
      param: { client_id: "clientId" },
    });
    const metadata = await response.text();

    expect(metadata).toContain(
      new X509Certificate(live.cert).toString("base64"),
    );
    expect(metadata).not.toContain(
      new X509Certificate(retired.cert).toString("base64"),
    );
  });
});

describe("/samlp/{client_id}/logout — SAML single logout", () => {
  function buildLogoutRequest(sessionIndex?: string): string {
    const idx = sessionIndex
      ? `<samlp:SessionIndex>${sessionIndex}</samlp:SessionIndex>`
      : "";
    return encodeSamlRequest(
      `<samlp:LogoutRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_logout1" Version="2.0" IssueInstant="2026-01-01T00:00:00Z"><saml:Issuer>https://sp.example/sp</saml:Issuer><saml:NameID>email|userId</saml:NameID>${idx}</samlp:LogoutRequest>`,
    );
  }

  async function logs(env: any) {
    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 50,
      include_totals: true,
    });
    return logs;
  }

  it("revokes the session, logs slo and redirects to the configured callback", async () => {
    const { samlApp, env } = await getTestServer();
    await env.data.clients.update("tenantId", "clientId", {
      addons: { samlp: { logout: { callback: "https://sp.example/slo" } } },
    });
    const loginSession = await env.data.loginSessions.create("tenantId", {
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      csrf_token: "csrf",
      authParams: { client_id: "clientId" },
    });
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    await env.data.sessions.create("tenantId", {
      id: "saml-sid",
      user_id: "email|userId",
      login_session_id: loginSession.id,
      used_at: new Date().toISOString(),
      device: {},
      clients: ["clientId"],
      expires_at: expiresAt,
      idle_expires_at: expiresAt,
    });

    const client = testClient(samlApp, env);
    const response = await client[":client_id"].logout.$get({
      param: { client_id: "clientId" },
      query: {
        SAMLRequest: buildLogoutRequest("saml-sid"),
        RelayState: "rs",
      },
    });

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://sp.example/slo");
    expect(location.searchParams.get("SAMLResponse")).toBeTruthy();
    expect(location.searchParams.get("RelayState")).toBe("rs");

    const session = await env.data.sessions.get("tenantId", "saml-sid");
    expect(session?.revoked_at).toBeDefined();

    await vi.waitFor(async () => {
      const entry = (await logs(env)).find((l: any) => l.type === "slo");
      expect(entry).toBeDefined();
      expect(entry.details?.client_id).toBe("clientId");
      expect(entry.details?.session_id).toBe("saml-sid");
      expect(entry.details?.login_session_id).toBe(loginSession.id);
    });
  });

  it("logs flo with a reason when the session does not exist", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);
    await env.data.clients.update("tenantId", "clientId", {
      addons: { samlp: {} },
    });

    const response = await client[":client_id"].logout.$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: buildLogoutRequest("missing") },
    });

    expect(response.status).toBe(400);
    await vi.waitFor(async () => {
      const entry = (await logs(env)).find((l: any) => l.type === "flo");
      expect(entry).toBeDefined();
      expect(entry.details?.reason).toBe("Session not found");
    });
  });

  it("logs flo when the SAML addon is not enabled", async () => {
    const { samlApp, env } = await getTestServer();
    const client = testClient(samlApp, env);

    const response = await client[":client_id"].logout.$get({
      param: { client_id: "clientId" },
      query: { SAMLRequest: buildLogoutRequest("x") },
    });

    expect(response.status).toBe(400);
    await vi.waitFor(async () => {
      const entry = (await logs(env)).find((l: any) => l.type === "flo");
      expect(entry?.details?.reason).toMatch(/SAML addon is not enabled/);
    });
  });
});
