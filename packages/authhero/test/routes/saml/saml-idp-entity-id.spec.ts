import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import { getTestServer, TestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";
import { createX509Certificate } from "../../../src/utils/encryption";
import { getSamlIdpEntityId } from "../../../src/helpers/saml-idp-issuer";

/**
 * The IdP entityID is part of every SAML SP's trust configuration. Existing
 * SAML clients keep the deployment-wide ISSUER they always had; clients that
 * get the SAML addon through the Management API are pinned to the tenant's
 * issuer URL in addons.samlp.issuer.
 */

const TENANT = "tenantId";
const CUSTOM_DOMAIN = "login.acme.example";

async function addReadyCustomDomain(server: TestServer) {
  await server.env.data.customDomains.create(TENANT, {
    custom_domain_id: "cd-acme",
    domain: CUSTOM_DOMAIN,
    type: "auth0_managed_certs",
  });
  await server.env.data.customDomains.update(TENANT, "cd-acme", {
    status: "ready",
  });
}

async function management(
  server: TestServer,
  method: string,
  path: string,
  body?: unknown,
) {
  return server.managementApp.request(
    path,
    {
      method,
      headers: {
        authorization: `Bearer ${await getAdminToken()}`,
        "tenant-id": TENANT,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    server.env,
  );
}

async function metadataOf(server: TestServer, clientId: string) {
  const key = await createX509Certificate({ name: "CN=saml" });
  await server.env.data.keys.create({ ...key, type: "saml_encryption" });
  const response = await server.samlApp.request(
    `/metadata/${clientId}`,
    {},
    server.env,
  );
  expect(response.status).toBe(200);
  const xml = await response.text();
  const parsed = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
  }).parse(xml);
  return { entityId: parsed.EntityDescriptor["@_entityID"], xml };
}

async function storedIssuer(server: TestServer, clientId: string) {
  const client = await server.env.data.clients.get(TENANT, clientId);
  const samlp: unknown = client?.addons?.samlp;
  return typeof samlp === "object" && samlp !== null && "issuer" in samlp
    ? samlp.issuer
    : undefined;
}

describe("SAML IdP entityID", () => {
  describe("getSamlIdpEntityId", () => {
    it("is addons.samlp.issuer when set, else ISSUER", async () => {
      const { env } = await getTestServer();
      expect(getSamlIdpEntityId(env, {})).toBe(env.ISSUER);
      expect(getSamlIdpEntityId(env, { addons: { samlp: {} } })).toBe(
        env.ISSUER,
      );
      expect(
        getSamlIdpEntityId(env, {
          addons: { samlp: { issuer: "urn:pinned" } },
        }),
      ).toBe("urn:pinned");
    });
  });

  it("stays ISSUER for an existing SAML client without an issuer, even with a custom domain", async () => {
    const server = await getTestServer();
    await addReadyCustomDomain(server);
    await server.env.data.clients.update(TENANT, "clientId", {
      addons: { samlp: { audience: "urn:sp" } },
    });

    const { entityId, xml } = await metadataOf(server, "clientId");
    expect(entityId).toBe(server.env.ISSUER);
    // The endpoints move to the tenant's host; the shared host keeps
    // serving them.
    expect(xml).toContain(`https://${CUSTOM_DOMAIN}/samlp/clientId`);
  });

  it("keeps the ISSUER entityID when an existing SAML client is updated", async () => {
    const server = await getTestServer();
    await addReadyCustomDomain(server);
    await server.env.data.clients.update(TENANT, "clientId", {
      addons: { samlp: { audience: "urn:sp" } },
    });

    const response = await management(server, "PATCH", "/clients/clientId", {
      addons: { samlp: { audience: "urn:sp:new" } },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await storedIssuer(server, "clientId")).toBeUndefined();
    expect((await metadataOf(server, "clientId")).entityId).toBe(
      server.env.ISSUER,
    );
  });

  it("pins a new SAML client to the tenant's issuer URL", async () => {
    const server = await getTestServer();
    await addReadyCustomDomain(server);

    const response = await management(server, "POST", "/clients", {
      name: "Vimeo",
      addons: { samlp: { audience: "urn:sp" } },
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const created: { client_id: string } = await response.json();

    expect(await storedIssuer(server, created.client_id)).toBe(
      `https://${CUSTOM_DOMAIN}/`,
    );
    expect((await metadataOf(server, created.client_id)).entityId).toBe(
      `https://${CUSTOM_DOMAIN}/`,
    );
  });

  it("pins a client that gets the SAML addon for the first time", async () => {
    const server = await getTestServer();

    const response = await management(server, "PATCH", "/clients/clientId", {
      addons: { samlp: { audience: "urn:sp" } },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    // Without a tenant host of its own the tenant's issuer is the shared one.
    expect(await storedIssuer(server, "clientId")).toBe(server.env.ISSUER);
  });

  it("keeps a pinned issuer when the addon is saved without it", async () => {
    const server = await getTestServer();
    await server.env.data.clients.update(TENANT, "clientId", {
      addons: { samlp: { audience: "urn:sp", issuer: "urn:pinned" } },
    });
    await addReadyCustomDomain(server);

    const response = await management(server, "PATCH", "/clients/clientId", {
      addons: { samlp: { audience: "urn:sp:new" } },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await storedIssuer(server, "clientId")).toBe("urn:pinned");
  });

  it("treats an empty issuer from a form as unset", async () => {
    const server = await getTestServer();
    await addReadyCustomDomain(server);

    const created = await management(server, "POST", "/clients", {
      name: "Form",
      addons: { samlp: { audience: "urn:sp", issuer: "" } },
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const { client_id }: { client_id: string } = await created.json();
    expect(await storedIssuer(server, client_id)).toBe(
      `https://${CUSTOM_DOMAIN}/`,
    );

    // An existing client saved with an empty issuer keeps ISSUER.
    await server.env.data.clients.update(TENANT, "clientId", {
      addons: { samlp: { audience: "urn:sp" } },
    });
    const response = await management(server, "PATCH", "/clients/clientId", {
      addons: { samlp: { audience: "urn:sp", issuer: null } },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await storedIssuer(server, "clientId")).toBeUndefined();
  });

  it("uses an explicit issuer override", async () => {
    const server = await getTestServer();

    const response = await management(server, "PATCH", "/clients/clientId", {
      addons: { samlp: { audience: "urn:sp", issuer: "urn:custom:idp" } },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await metadataOf(server, "clientId")).entityId).toBe(
      "urn:custom:idp",
    );
  });
});
