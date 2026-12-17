import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testClient } from "hono/testing";
import * as x509 from "@peculiar/x509";
import { XMLParser } from "fast-xml-parser";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import {
  inflateDecompress,
  verifyRedirectBindingSignature,
} from "@authhero/saml/core";
import { LocalSamlSigner } from "@authhero/saml/local-signer";
import { LocalSamlVerifier } from "@authhero/saml/local-verifier";
import { getTestServer } from "../helpers/test-server";
import { getAdminToken } from "../helpers/token";
import { findHrdConnection } from "../../src/helpers/hrd";
import { mintScimToken } from "../../src/helpers/scim/mint-token";
import { createX509Certificate } from "../../src/utils/encryption";
import { mapSamlAssertion } from "../../src/strategies/samlp";
import type { Connection } from "@authhero/adapter-interfaces";

const IDP = "https://idp.example.com/metadata";
const SIGN_IN = "https://idp.example.com/sso";
const CONNECTION = "okta-saml";
const ACS = `http://localhost:3000/login/callback?connection=${CONNECTION}`;
const SP_ENTITY_ID = `urn:auth0:tenantId:${CONNECTION}`;

interface KeyMaterial {
  privateKeyPem: string;
  certPem: string;
  certDer: string;
}

async function createKeyMaterial(name: string): Promise<KeyMaterial> {
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 2048,
  };
  const keys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: `CN=${name}`,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: alg,
    keys,
  });
  const pkcs8 = Buffer.from(
    await crypto.subtle.exportKey("pkcs8", keys.privateKey),
  ).toString("base64");
  return {
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`,
    certPem: cert.toString("pem"),
    certDer: cert.toString("base64"),
  };
}

const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function buildResponse(opts: {
  inResponseTo: string;
  status?: string;
  nameId?: string;
  connection?: string;
}) {
  const acs = `http://localhost:3000/login/callback?connection=${opts.connection ?? CONNECTION}`;
  const audience = `urn:auth0:tenantId:${opts.connection ?? CONNECTION}`;
  const status = opts.status ?? "urn:oasis:names:tc:SAML:2.0:status:Success";
  const assertion =
    status === "urn:oasis:names:tc:SAML:2.0:status:Success"
      ? `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_a1" Version="2.0" IssueInstant="${iso(0)}">` +
        `<saml:Issuer>${IDP}</saml:Issuer>` +
        `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.nameId ?? "jane@example.com"}</saml:NameID>` +
        `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${opts.inResponseTo}" NotOnOrAfter="${iso(300_000)}" Recipient="${acs.replace(/&/g, "&amp;")}"/></saml:SubjectConfirmation></saml:Subject>` +
        `<saml:Conditions NotBefore="${iso(-60_000)}" NotOnOrAfter="${iso(300_000)}"><saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
        `<saml:AuthnStatement AuthnInstant="${iso(0)}" SessionIndex="_sess1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
        `<saml:AttributeStatement>` +
        `<saml:Attribute Name="http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname"><saml:AttributeValue>Jane</saml:AttributeValue></saml:Attribute>` +
        `<saml:Attribute Name="http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname"><saml:AttributeValue>Doe</saml:AttributeValue></saml:Attribute>` +
        `<saml:Attribute Name="groups"><saml:AttributeValue>admins</saml:AttributeValue><saml:AttributeValue>staff</saml:AttributeValue></saml:Attribute>` +
        `</saml:AttributeStatement>` +
        `</saml:Assertion>`
      : "";
  return (
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp1" Version="2.0" IssueInstant="${iso(0)}" InResponseTo="${opts.inResponseTo}">` +
    `<saml:Issuer>${IDP}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${status}"/>${status.endsWith("Success") ? "" : "<samlp:StatusMessage>User cancelled</samlp:StatusMessage>"}</samlp:Status>` +
    assertion +
    `</samlp:Response>`
  );
}

async function signedResponse(
  key: KeyMaterial,
  opts: Parameters<typeof buildResponse>[0],
) {
  const signed = await new LocalSamlSigner().signSAML(
    buildResponse(opts),
    key.privateKeyPem,
    key.certPem,
  );
  return Buffer.from(signed, "utf8").toString("base64");
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
});

describe("samlp connections (AuthHero as SAML SP)", () => {
  let idpKey: KeyMaterial;
  let otherKey: KeyMaterial;

  beforeAll(async () => {
    idpKey = await createKeyMaterial("idp");
    otherKey = await createKeyMaterial("other");
  });

  async function setup(
    options: Record<string, unknown> = {},
    { verifier = true }: { verifier?: boolean } = {},
  ) {
    const server = await getTestServer();
    if (verifier) server.env.samlVerifier = new LocalSamlVerifier();
    await server.env.data.connections.create("tenantId", {
      id: "saml-okta",
      name: CONNECTION,
      strategy: "samlp",
      options: {
        signInEndpoint: SIGN_IN,
        signingCert: idpKey.certPem,
        issuer: IDP,
        ...options,
      },
    });
    return server;
  }

  async function startLogin(
    server: Awaited<ReturnType<typeof setup>>,
    connection = CONNECTION,
  ) {
    const oauthClient = testClient(server.oauthApp, server.env);
    const response = await oauthClient.authorize.$get(
      {
        query: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "state",
          connection,
          response_type: AuthorizationResponseType.CODE,
        },
      },
      { headers: { origin: "https://example.com" } },
    );
    return response;
  }

  async function redirectLogin(
    server: Awaited<ReturnType<typeof setup>>,
    connection = CONNECTION,
  ) {
    const response = await startLogin(server, connection);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    const relayState = location.searchParams.get("RelayState")!;
    const requestXml = await inflateDecompress(
      location.searchParams.get("SAMLRequest")!,
    );
    const request = parser.parse(requestXml).AuthnRequest;
    return { location, relayState, request };
  }

  async function lastFailureDescription(
    server: Awaited<ReturnType<typeof setup>>,
  ) {
    const { logs } = await server.env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });
    return logs
      .filter((l) => l.type === "f")
      .map((l) => l.description)
      .join("\n");
  }

  function postAcs(
    server: Awaited<ReturnType<typeof setup>>,
    fields: Record<string, string>,
    connection = CONNECTION,
  ) {
    return server.oauthApp.request(
      `/login/callback?connection=${connection}`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      },
      server.env,
    );
  }

  it("sends an AuthnRequest and logs the user in from a signed response", async () => {
    const server = await setup();
    const { location, relayState, request } = await redirectLogin(server);

    expect(`${location.origin}${location.pathname}`).toBe(SIGN_IN);
    expect(location.searchParams.get("Signature")).toBeNull();
    expect(request["@_AssertionConsumerServiceURL"]).toBe(ACS);
    expect(request["@_Destination"]).toBe(SIGN_IN);
    expect(request.Issuer).toBe(SP_ENTITY_ID);

    // The request id is kept with the state for the InResponseTo check.
    const stateCode = await server.env.data.codes.get(
      "tenantId",
      relayState,
      "oauth2_state",
    );
    expect(stateCode?.code_verifier).toBe(request["@_ID"]);

    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
      }),
      RelayState: relayState,
    });
    expect(response.status, await response.clone().text()).toBe(302);
    expect(response.headers.get("location")).not.toContain("error");

    const user = await server.env.data.users.get(
      "tenantId",
      `samlp|${CONNECTION}|jane@example.com`,
    );
    expect(user).toMatchObject({
      email: "jane@example.com",
      given_name: "Jane",
      family_name: "Doe",
      provider: "samlp",
      connection: CONNECTION,
    });
    const profileData = JSON.parse(user!.profileData!);
    expect(profileData.groups).toEqual(["admins", "staff"]);
    expect(profileData.sessionIndex).toBe("_sess1");
  });

  it("logs a SCIM-provisioned user in without creating another one", async () => {
    const server = await setup();
    const { data } = server.env;
    await data.scimConfigurations!.create("tenantId", {
      connection_id: "saml-okta",
      user_id_attribute: "userName",
      mapping: [],
    });
    const minted = await mintScimToken();
    await data.scimTokens!.create("tenantId", {
      token_id: minted.token_id,
      connection_id: "saml-okta",
      token_hash: minted.token_hash,
      scopes: [],
    });
    const provisioned = await server.app.request(
      "/scim/v2/connections/saml-okta/Users",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${minted.token}`,
          "tenant-id": "tenantId",
          "content-type": "application/scim+json",
        },
        body: JSON.stringify({
          userName: "Jane@Example.com",
          externalId: "00u1",
        }),
      },
      server.env,
    );
    expect(provisioned.status).toBe(201);
    const { id } = await provisioned.json();

    const { relayState, request } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
        nameId: "Jane@Example.com",
      }),
      RelayState: relayState,
    });
    expect(response.headers.get("location")).not.toContain("error");

    const { users } = await data.users.list("tenantId", {
      page: 0,
      per_page: 10,
      include_totals: false,
      q: `connection:${CONNECTION}`,
    });
    expect(users.map((user) => user.user_id)).toEqual([id]);
    const { sessions } = await data.sessions.list("tenantId", {
      page: 0,
      per_page: 10,
      include_totals: false,
    });
    expect(sessions.map((session) => session.user_id)).toEqual([id]);
  });

  it("refuses a SCIM-deactivated identity that is linked to an active user", async () => {
    const server = await setup();
    const { data } = server.env;
    // Email account linking attaches the provisioned identity to this user.
    await data.users.create("tenantId", {
      user_id: "auth2|existing",
      email: "jane@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    await data.scimConfigurations!.create("tenantId", {
      connection_id: "saml-okta",
      user_id_attribute: "userName",
      mapping: [],
    });
    const minted = await mintScimToken();
    await data.scimTokens!.create("tenantId", {
      token_id: minted.token_id,
      connection_id: "saml-okta",
      token_hash: minted.token_hash,
      scopes: [],
    });
    const scim = (method: string, path: string, body: unknown) =>
      server.app.request(
        `/scim/v2/connections/saml-okta/Users${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${minted.token}`,
            "tenant-id": "tenantId",
            "content-type": "application/scim+json",
          },
          body: JSON.stringify(body),
        },
        server.env,
      );
    const provisioned = await scim("POST", "", {
      userName: "jane@example.com",
      externalId: "00u1",
    });
    expect(provisioned.status).toBe(201);
    const { id } = await provisioned.json();
    expect((await data.users.get("tenantId", id))!.linked_to).toBe(
      "auth2|existing",
    );

    const deactivated = await scim("PATCH", `/${encodeURIComponent(id)}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", path: "active", value: false }],
    });
    expect(deactivated.status).toBe(200);
    expect((await data.users.get("tenantId", id))!.blocked).toBe(true);
    expect((await data.users.get("tenantId", "auth2|existing"))!.blocked).toBe(
      false,
    );

    const { relayState, request } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
        nameId: "jane@example.com",
      }),
      RelayState: relayState,
    });
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("error_description")).toBe(
      "User is blocked",
    );
    const { sessions } = await data.sessions.list("tenantId", {
      page: 0,
      per_page: 10,
      include_totals: false,
    });
    expect(sessions).toEqual([]);
  });

  it("refuses to replay a response", async () => {
    const server = await setup();
    const { relayState, request } = await redirectLogin(server);
    const fields = {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
      }),
      RelayState: relayState,
    };

    const first = await postAcs(server, fields);
    expect(first.headers.get("location")).not.toContain("error");

    const replay = await postAcs(server, fields);
    expect(replay.status).toBe(302);
    expect(replay.headers.get("location")).toContain(
      "/u2/error?error=state_not_found",
    );
  });

  it("rejects a response signed by another key", async () => {
    const server = await setup();
    const { relayState, request } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(otherKey, {
        inResponseTo: request["@_ID"],
      }),
      RelayState: relayState,
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "error=connection_error",
    );
    expect(
      await server.env.data.users.get(
        "tenantId",
        `samlp|${CONNECTION}|jane@example.com`,
      ),
    ).toBeNull();
    expect(await lastFailureDescription(server)).toContain(
      "signature is invalid",
    );
  });

  it("rejects an answer to another AuthnRequest", async () => {
    const server = await setup();
    const { relayState } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, { inResponseTo: "_other" }),
      RelayState: relayState,
    });
    expect(response.headers.get("location")).toContain(
      "error=connection_error",
    );
    expect(await lastFailureDescription(server)).toContain(
      "InResponseTo does not match",
    );
  });

  it("fails closed without a configured verifier", async () => {
    const server = await setup({}, { verifier: false });
    const { relayState, request } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
      }),
      RelayState: relayState,
    });
    expect(response.headers.get("location")).toContain(
      "error=connection_error",
    );
    expect(await lastFailureDescription(server)).toContain(
      "verification is not configured",
    );
  });

  it("reports an IdP error status as access_denied", async () => {
    const server = await setup();
    const { relayState, request } = await redirectLogin(server);
    const response = await postAcs(server, {
      SAMLResponse: Buffer.from(
        buildResponse({
          inResponseTo: request["@_ID"],
          status: "urn:oasis:names:tc:SAML:2.0:status:Responder",
        }),
      ).toString("base64"),
      RelayState: relayState,
    });
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("error_description")).toBe(
      "User cancelled",
    );
  });

  it("rejects IdP-initiated responses", async () => {
    const server = await setup();
    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, { inResponseTo: "_x" }),
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "/u2/error?error=invalid_request",
    );
  });

  it("signs the AuthnRequest when signSAMLRequest is set", async () => {
    const server = await setup({ signSAMLRequest: true });
    // The test server has no SAML key yet.
    const samlKey = await createX509Certificate({ name: "CN=saml" });
    await server.env.data.keys.create({
      ...samlKey,
      type: "saml_encryption",
      tenant_id: "tenantId",
    });

    const { location } = await redirectLogin(server);
    expect(location.searchParams.get("SigAlg")).toBe(
      "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    );

    // The signature verifies with the tenant certificate, and covers the
    // RelayState and the request.
    const spki = new Uint8Array(
      new x509.X509Certificate(samlKey.cert).publicKey.rawData,
    );
    const rawQuery = location.search.slice(1);
    const verify = (query: string) =>
      verifyRedirectBindingSignature({
        rawQuery: query,
        parameter: "SAMLRequest",
        spkiKeys: [spki],
      });
    expect(await verify(rawQuery)).toBe(true);
    expect(
      await verify(rawQuery.replace(/RelayState=[^&]+/, "RelayState=changed")),
    ).toBe(false);
    expect(
      await verify(rawQuery.replace(/SAMLRequest=[^&]+/, "SAMLRequest=AAAA")),
    ).toBe(false);
  });

  it("never hands one SAML connection's user to another IdP asserting the same email", async () => {
    const server = await setup();
    await server.env.data.connections.create("tenantId", {
      id: "saml-partner",
      name: "partner-saml",
      strategy: "samlp",
      options: {
        signInEndpoint: SIGN_IN,
        signingCert: idpKey.certPem,
        issuer: IDP,
      },
    });

    const first = await redirectLogin(server);
    await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: first.request["@_ID"],
      }),
      RelayState: first.relayState,
    });
    expect(
      await server.env.data.users.get(
        "tenantId",
        `samlp|${CONNECTION}|jane@example.com`,
      ),
    ).not.toBeNull();

    // The partner IdP asserts the same email for a different subject.
    const second = await redirectLogin(server, "partner-saml");
    const response = await postAcs(
      server,
      {
        SAMLResponse: await signedResponse(idpKey, {
          inResponseTo: second.request["@_ID"],
          connection: "partner-saml",
        }),
        RelayState: second.relayState,
      },
      "partner-saml",
    );
    const location = response.headers.get("location") ?? "";
    expect(response.status === 302 && !location.includes("error")).toBe(false);
    const sessions = await server.env.data.sessions.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });
    // Only the first login produced a session.
    expect(sessions.sessions).toHaveLength(1);
    // The refusal is a normal login error the administrator can act on.
    expect(location).toContain("error=access_denied");
    expect(await lastFailureDescription(server)).toContain(
      `user samlp|${CONNECTION}|jane@example.com of connection ${CONNECTION}`,
    );
  });

  it("requires a user id from the identity provider", async () => {
    const server = await setup();
    const { relayState, request } = await redirectLogin(server);

    const response = await postAcs(server, {
      SAMLResponse: await signedResponse(idpKey, {
        inResponseTo: request["@_ID"],
        nameId: "  ",
      }),
      RelayState: relayState,
    });

    // A blank NameID reaches the mapping empty and is refused there.
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("error=");
    const { users } = await server.env.data.users.list("tenantId", {
      q: "provider:samlp",
    });
    expect(users).toHaveLength(0);
  });

  it("uses an auto-submitting form for the HTTP-POST binding", async () => {
    const server = await setup({
      protocolBinding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
    });
    const response = await startLogin(server);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(`action="${SIGN_IN}"`);
    const samlRequest = html.match(/name="SAMLRequest" value="([^"]+)"/)![1]!;
    const xml = Buffer.from(samlRequest, "base64").toString("utf8");
    expect(
      parser.parse(xml).AuthnRequest["@_AssertionConsumerServiceURL"],
    ).toBe(ACS);
    expect(html).toMatch(/name="RelayState" value="[^"]+"/);
  });

  it("publishes SP metadata", async () => {
    const server = await setup();
    const response = await server.samlApp.request(
      `/metadata?connection=${CONNECTION}`,
      { headers: { "tenant-id": "tenantId" } },
      server.env,
    );
    expect(response.status).toBe(200);
    const metadata = parser.parse(await response.text()).EntityDescriptor;
    expect(metadata["@_entityID"]).toBe(SP_ENTITY_ID);
    expect(
      metadata.SPSSODescriptor.AssertionConsumerService["@_Location"],
    ).toBe(ACS);

    const missing = await server.samlApp.request(
      `/metadata?connection=nope`,
      { headers: { "tenant-id": "tenantId" } },
      server.env,
    );
    expect(missing.status).toBe(404);
  });

  it("lists the ACS URL of each host a login can start on", async () => {
    // Logins keep the host they start on: the shared host (the default when
    // the tenant has no platform subdomain) and the tenant's custom domain.
    // The metadata must list both.
    const server = await setup();
    await server.env.data.customDomains.create("tenantId", {
      custom_domain_id: "cd-acme",
      domain: "login.acme.example",
      type: "auth0_managed_certs",
    });
    await server.env.data.customDomains.update("tenantId", "cd-acme", {
      status: "ready",
    });

    const { request } = await redirectLogin(server);
    expect(request["@_AssertionConsumerServiceURL"]).toBe(ACS);

    const response = await server.samlApp.request(
      `/metadata?connection=${CONNECTION}`,
      { headers: { "tenant-id": "tenantId" } },
      server.env,
    );
    expect(response.status).toBe(200);
    const acs = parser.parse(await response.text()).EntityDescriptor
      .SPSSODescriptor.AssertionConsumerService;
    expect(acs).toEqual([
      expect.objectContaining({
        "@_Location": ACS,
        "@_isDefault": "true",
      }),
      expect.objectContaining({
        "@_Location": `https://login.acme.example/login/callback?connection=${CONNECTION}`,
        "@_index": "1",
      }),
    ]);
  });

  it("defaults to the tenant subdomain's ACS URL with tenantSubdomains", async () => {
    // With tenantSubdomains on, Universal Logins on the shared host send the
    // subdomain's ACS (the default); logins on the custom domain and direct
    // logins on the shared host keep theirs, so the metadata lists them too.
    // A tenant id that is a DNS label (the default test tenant's isn't).
    const server = await getTestServer();
    server.env.tenantSubdomains = true;
    await server.env.data.tenants.create({
      id: "acme",
      friendly_name: "Acme",
      audience: "https://acme.example.com",
      sender_email: "login@example.com",
      sender_name: "Acme",
    });
    await server.env.data.connections.create("acme", {
      id: "saml-acme",
      name: CONNECTION,
      strategy: "samlp",
      options: {
        signInEndpoint: SIGN_IN,
        signingCert: idpKey.certPem,
        issuer: IDP,
      },
    });
    await server.env.data.customDomains.create("acme", {
      custom_domain_id: "cd-acme",
      domain: "login.acme.example",
      type: "auth0_managed_certs",
    });
    await server.env.data.customDomains.update("acme", "cd-acme", {
      status: "ready",
    });

    const response = await server.samlApp.request(
      `/metadata?connection=${CONNECTION}`,
      { headers: { "tenant-id": "acme" } },
      server.env,
    );
    expect(response.status).toBe(200);
    const acs = parser.parse(await response.text()).EntityDescriptor
      .SPSSODescriptor.AssertionConsumerService;
    expect(acs.map((a: Record<string, string>) => a["@_Location"])).toEqual([
      `https://acme.localhost:3000/login/callback?connection=${CONNECTION}`,
      `https://login.acme.example/login/callback?connection=${CONNECTION}`,
      ACS,
    ]);
  });

  it("takes part in home realm discovery", async () => {
    const server = await setup({ domain_aliases: ["example.org"] });
    const { connections } = await server.env.data.connections.list("tenantId");
    expect(findHrdConnection("jane@example.org", connections)?.name).toBe(
      CONNECTION,
    );
  });

  describe("user id mapping", () => {
    const assertion = {
      assertionId: "_a",
      nameId: "jane@example.com",
      nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      attributes: { employeeId: "E42", upn: "jane@corp.example.com" },
    };
    const connectionWith = (options: Connection["options"]): Connection => ({
      id: "c",
      name: CONNECTION,
      strategy: "samlp",
      options,
      created_at: "",
      updated_at: "",
    });
    const subFor = (options: Connection["options"]) =>
      mapSamlAssertion(connectionWith(options), assertion).userinfo.sub;

    it("defaults to the NameID", () => {
      expect(subFor({})).toBe(`${CONNECTION}|jane@example.com`);
    });

    it("follows Auth0's fieldsMap.user_id, with the NameID as nameidentifier", () => {
      expect(
        subFor({ fieldsMap: { user_id: ["missing", "employeeId"] } }),
      ).toBe(`${CONNECTION}|E42`);
      expect(
        subFor({
          fieldsMap: {
            user_id: [
              "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
              "employeeId",
            ],
          },
        }),
      ).toBe(`${CONNECTION}|jane@example.com`);
    });

    it("prefers user_id_attribute and fails when the attribute is missing", () => {
      expect(
        subFor({
          user_id_attribute: "upn",
          fieldsMap: { user_id: "employeeId" },
        }),
      ).toBe(`${CONNECTION}|jane@corp.example.com`);
      expect(() => subFor({ fieldsMap: { user_id: "toString" } })).toThrow(
        /no value for the user id attribute/,
      );
      // user_id_attribute names an attribute, never the NameID alias.
      expect(() =>
        subFor({
          user_id_attribute:
            "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
        }),
      ).toThrow(/no value for the user id attribute/);
    });

    it("maps custom fields whose names exist on Object.prototype", () => {
      const { raw } = mapSamlAssertion(
        connectionWith({ fieldsMap: { constructor: "employeeId" } }),
        assertion,
      );
      expect(
        raw && Object.getOwnPropertyDescriptor(raw, "constructor")?.value,
      ).toBe("E42");
    });
  });

  describe("management API", () => {
    const idpMetadata = (certDer: string) =>
      `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${IDP}">` +
      `<md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
      `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certDer}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
      `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.com/slo"/>` +
      `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${SIGN_IN}"/>` +
      `</md:IDPSSODescriptor></md:EntityDescriptor>`;

    const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
    const POST = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";
    const POST_SIGN_IN = "https://idp.example.com/sso/post";
    const bothBindings = (certDer: string) =>
      idpMetadata(certDer).replace(
        "</md:IDPSSODescriptor>",
        `<md:SingleSignOnService Binding="${POST}" Location="${POST_SIGN_IN}"/></md:IDPSSODescriptor>`,
      );

    async function createConnection(options: Record<string, unknown>) {
      const { managementApp, env } = await getTestServer();
      const managementClient = testClient(managementApp, env);
      const token = await getAdminToken();
      return managementClient.connections.$post(
        {
          json: { name: "saml-from-metadata", strategy: "samlp", options },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("keeps the sign-in endpoint paired with a changed binding", async () => {
      const { managementApp, env } = await getTestServer();
      const managementClient = testClient(managementApp, env);
      const token = await getAdminToken();
      const auth = { headers: { authorization: `Bearer ${token}` } };
      const header = { "tenant-id": "tenantId" };

      const created = await managementClient.connections.$post(
        {
          json: {
            name: "saml-bindings",
            strategy: "samlp",
            options: { metadataXml: bothBindings(idpKey.certDer) },
          },
          header,
        },
        auth,
      );
      const connection = await created.json();
      expect(connection.options).toMatchObject({
        signInEndpoint: SIGN_IN,
        protocolBinding: REDIRECT,
      });

      // Resubmit the full options with only the binding changed.
      const patched = await managementClient.connections[":id"].$patch(
        {
          param: { id: connection.id },
          json: { options: { ...connection.options, protocolBinding: POST } },
          header,
        },
        auth,
      );
      expect(patched.status).toBe(200);
      expect((await patched.json()).options).toMatchObject({
        signInEndpoint: POST_SIGN_IN,
        protocolBinding: POST,
      });
    });

    it("re-reads metadataUrl when metadataXml is cleared", async () => {
      const { managementApp, env } = await getTestServer();
      const managementClient = testClient(managementApp, env);
      const token = await getAdminToken();
      const auth = { headers: { authorization: `Bearer ${token}` } };
      const header = { "tenant-id": "tenantId" };
      const fromUrl = vi.fn(
        async () =>
          new Response(
            idpMetadata(idpKey.certDer).replace(SIGN_IN, POST_SIGN_IN),
            { status: 200 },
          ),
      );
      vi.stubGlobal("fetch", fromUrl);

      const created = await managementClient.connections.$post(
        {
          json: {
            name: "saml-both-sources",
            strategy: "samlp",
            options: {
              metadataXml: idpMetadata(idpKey.certDer),
              metadataUrl: "https://idp.example.com/metadata",
            },
          },
          header,
        },
        auth,
      );
      const connection = await created.json();
      expect(connection.options.signInEndpoint).toBe(SIGN_IN);
      expect(fromUrl).not.toHaveBeenCalled();

      const { metadataXml: _cleared, ...withoutXml } = connection.options;
      const patched = await managementClient.connections[":id"].$patch(
        { param: { id: connection.id }, json: { options: withoutXml }, header },
        auth,
      );
      expect(patched.status).toBe(200);
      expect(fromUrl).toHaveBeenCalledTimes(1);
      const patchedConnection = await patched.json();
      expect(patchedConnection.options.signInEndpoint).toBe(POST_SIGN_IN);

      // Unchanged source and binding: no fetch.
      const again = await managementClient.connections[":id"].$patch(
        {
          param: { id: connection.id },
          json: { options: patchedConnection.options },
          header,
        },
        auth,
      );
      expect(again.status).toBe(200);
      expect(fromUrl).toHaveBeenCalledTimes(1);
    });

    it("rejects a binding the metadata does not offer", async () => {
      const response = await createConnection({
        metadataXml: idpMetadata(idpKey.certDer),
        protocolBinding: POST,
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("HTTP-POST binding");
    });

    it("rejects signed requests over HTTP-POST", async () => {
      const response = await createConnection({
        signInEndpoint: SIGN_IN,
        signingCert: idpKey.certPem,
        protocolBinding: POST,
        signSAMLRequest: true,
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("signSAMLRequest");
    });

    it("rejects an empty metadata download", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 204 })),
      );
      const response = await createConnection({
        metadataUrl: "https://idp.example.com/metadata",
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("is empty");
    });

    it("rejects DER that is not an X.509 certificate", async () => {
      // A bare SEQUENCE: looks like DER, is no certificate.
      const response = await createConnection({
        signInEndpoint: SIGN_IN,
        signingCert: "MAMCAQA=",
      });
      expect(response.status).toBe(400);
    });

    it("fills the connection from metadataXml", async () => {
      const response = await createConnection({
        metadataXml: idpMetadata(idpKey.certDer),
      });
      expect(response.status).toBe(201);
      const connection = await response.json();
      expect(connection.options).toMatchObject({
        signInEndpoint: SIGN_IN,
        signOutEndpoint: "https://idp.example.com/slo",
        issuer: IDP,
        protocolBinding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
      });
      expect(connection.options.signingCert).toContain(
        "-----BEGIN CERTIFICATE-----",
      );
    });

    it("rejects invalid metadata and certificates", async () => {
      expect(
        (await createConnection({ metadataXml: "<not-metadata/>" })).status,
      ).toBe(400);
      expect(
        (
          await createConnection({
            signInEndpoint: SIGN_IN,
            signingCert: "not a certificate",
          })
        ).status,
      ).toBe(400);
    });
  });
});
