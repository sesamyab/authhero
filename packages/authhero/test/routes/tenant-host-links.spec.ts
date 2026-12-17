import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockGoogle } from "../helpers/mock-google";
import { TestServer, getTestServer } from "../helpers/test-server";
import { getAdminToken } from "../helpers/token";

/**
 * Links AuthHero generates for a tenant point at the tenant's own host
 * (custom domain, or `{tenant}.{issuer-host}` with `tenantSubdomains`), while
 * inbound requests on the shared host with `?tenant_id=` keep working: links
 * already sent stay valid.
 */

const TENANT = "acme";
const TENANT_HOST = "acme.localhost:3000";
const USER_ID = "email|acme-user";

async function setup(options: { tenantSubdomains?: boolean } = {}) {
  const server = await getTestServer();
  if (options.tenantSubdomains) server.env.tenantSubdomains = true;
  await server.env.data.tenants.create({
    id: TENANT,
    friendly_name: "Acme",
    audience: "https://acme.example.com",
    sender_email: "login@example.com",
    sender_name: "Acme",
  });
  await server.env.data.users.create(TENANT, {
    user_id: USER_ID,
    email: "user@acme.example",
    email_verified: false,
    provider: "email",
    connection: "email",
    is_social: false,
  });
  return server;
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

async function createVerificationTicket(server: TestServer): Promise<URL> {
  const response = await management(
    server,
    "POST",
    "/tickets/email-verification",
    { user_id: USER_ID },
  );
  expect(response.status, await response.clone().text()).toBe(201);
  const body: { ticket: string } = await response.json();
  return new URL(body.ticket);
}

async function isVerified(server: TestServer) {
  return (await server.env.data.users.get(TENANT, USER_ID))?.email_verified;
}

describe("tenant host links", () => {
  describe("tickets", () => {
    it("point at the tenant subdomain without tenant_id when tenantSubdomains is on", async () => {
      const server = await setup({ tenantSubdomains: true });
      const ticket = await createVerificationTicket(server);

      expect(ticket.host).toBe(TENANT_HOST);
      expect(ticket.pathname).toBe("/u2/tickets/email-verification");
      expect(ticket.searchParams.get("tenant_id")).toBeNull();

      // The tenant subdomain resolves the tenant on its own.
      const response = await server.app.request(
        `http://${TENANT_HOST}${ticket.pathname}${ticket.search}`,
        { headers: { host: TENANT_HOST } },
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await isVerified(server)).toBe(true);
    });

    it("keep the shared host and tenant_id when tenantSubdomains is off", async () => {
      const server = await setup();
      const ticket = await createVerificationTicket(server);

      expect(ticket.origin).toBe("http://localhost:3000");
      expect(ticket.searchParams.get("tenant_id")).toBe(TENANT);

      const response = await server.app.request(ticket.href, {}, server.env);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await isVerified(server)).toBe(true);
    });

    it("already sent on the shared host keep working after tenantSubdomains is turned on", async () => {
      const server = await setup({ tenantSubdomains: true });
      await server.env.data.codes.create(TENANT, {
        code_id: "old-ticket",
        code_type: "ticket",
        login_id: "old-ticket",
        user_id: USER_ID,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        state: JSON.stringify({ purpose: "email_verification" }),
      });

      const response = await server.app.request(
        `http://localhost:3000/u2/tickets/email-verification?ticket=old-ticket&tenant_id=${TENANT}`,
        {},
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await isVerified(server)).toBe(true);
    });

    it("prefer the tenant's ready custom domain", async () => {
      const server = await setup({ tenantSubdomains: true });
      await server.env.data.customDomains.create(TENANT, {
        custom_domain_id: "cd-acme",
        domain: "login.acme.example",
        type: "auth0_managed_certs",
      });
      await server.env.data.customDomains.update(TENANT, "cd-acme", {
        status: "ready",
      });

      const ticket = await createVerificationTicket(server);
      expect(ticket.origin).toBe("https://login.acme.example");
      expect(ticket.searchParams.get("tenant_id")).toBeNull();
    });
  });

  describe("organization invitations", () => {
    it("carry tenant_id on the shared host, so GET /u2/accept-invitation can resolve the tenant", async () => {
      const server = await setup();
      const created = await management(server, "POST", "/organizations", {
        name: "acme-org",
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const organization: { id: string } = await created.json();

      const response = await management(
        server,
        "POST",
        `/organizations/${organization.id}/invitations`,
        {
          inviter: { name: "Admin" },
          invitee: { email: "invitee@acme.example" },
          client_id: "clientId",
          send_invitation_email: false,
        },
      );
      expect(response.status, await response.clone().text()).toBe(201);
      const invite: { invitation_url: string } = await response.json();
      const url = new URL(invite.invitation_url);
      expect(url.origin).toBe("http://localhost:3000");
      expect(url.pathname).toBe("/u2/accept-invitation");
      expect(url.searchParams.get("tenant_id")).toBe(TENANT);
      expect(url.searchParams.get("organization")).toBe(organization.id);
    });
  });

  describe("Google Workspace setup links", () => {
    beforeEach(() => {
      new MockGoogle().install();
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    async function createConnection(server: TestServer) {
      const response = await management(server, "POST", "/connections", {
        name: "acme-workspace",
        strategy: "google-apps",
        options: {
          client_id: "google-client",
          client_secret: "google-secret",
          domain: "acme.example",
          api_enable_users: true,
        },
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const connection: { id: string; provisioning_ticket_url: string } =
        await response.json();
      return connection;
    }

    it("point at the tenant subdomain and open there without tenant_id", async () => {
      const server = await setup({ tenantSubdomains: true });
      const connection = await createConnection(server);
      const link = new URL(connection.provisioning_ticket_url);

      expect(link.host).toBe(TENANT_HOST);
      expect(link.pathname).toBe(`/p/google-apps/${connection.id}`);
      expect(link.searchParams.get("tenant_id")).toBeNull();

      const response = await server.oauthApp.request(
        link.pathname,
        { headers: { host: TENANT_HOST } },
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(302);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.origin).toBe("https://accounts.google.com");
    });

    it("sent earlier on the shared host keep working", async () => {
      const server = await setup({ tenantSubdomains: true });
      const connection = await createConnection(server);

      const response = await server.oauthApp.request(
        `/p/google-apps/${connection.id}?tenant_id=${TENANT}`,
        {},
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(302);
      // The consent's redirect_uri is the connection's callback on the
      // tenant's host, the same as when the link is opened there.
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.searchParams.get("redirect_uri")).toBe(
        `https://${TENANT_HOST}/login/callback`,
      );
    });
  });

  describe("device flow", () => {
    it("puts verification_uri on the tenant subdomain", async () => {
      const server = await setup({ tenantSubdomains: true });
      await server.env.data.clients.create(TENANT, {
        client_id: "acme-device",
        name: "Acme TV",
        grant_types: ["urn:ietf:params:oauth:grant-type:device_code"],
        token_endpoint_auth_method: "none",
      });

      const response = await server.oauthApp.request(
        "/oauth/device/code",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: "acme-device",
            scope: "openid",
          }).toString(),
        },
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const body: { verification_uri: string } = await response.json();
      expect(body.verification_uri).toBe(`https://${TENANT_HOST}/activate`);
    });
  });
});
