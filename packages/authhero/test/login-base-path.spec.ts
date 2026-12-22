import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  AuthorizationResponseType,
  Strategy,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "./helpers/test-server";
import { getAdminToken } from "./helpers/token";
import { USERNAME_PASSWORD_PROVIDER } from "../src/constants";
import { ensureTryConnectionClient } from "../src/helpers/try-connection-client";

const EMAIL = "password-user@example.com";
const PASSWORD = "Password1!";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type BasePath = "/u" | "/u2";

async function setup() {
  const server = await getTestServer({
    mockEmail: true,
    testTenantLanguage: "en",
  });
  const { env } = server;
  // Identifier first, then a password: no email link offered instead.
  await env.data.promptSettings.set("tenantId", { identifier_first: true });
  await env.data.connections.remove("tenantId", "email");
  const user_id = `${USERNAME_PASSWORD_PROVIDER}|passwordUserId`;
  await env.data.connections.update("tenantId", Strategy.USERNAME_PASSWORD, {
    strategy: Strategy.USERNAME_PASSWORD,
  });
  await env.data.users.create("tenantId", {
    email: EMAIL,
    email_verified: true,
    connection: Strategy.USERNAME_PASSWORD,
    provider: USERNAME_PASSWORD_PROVIDER,
    is_social: false,
    user_id,
  });
  await env.data.passwords.create("tenantId", {
    user_id,
    password: await bcryptjs.hash(PASSWORD, 10),
    algorithm: "bcrypt",
  });
  return server;
}

function request({ app, env }: TestServer, path: string, init?: RequestInit) {
  return app.request(path, init, env);
}

function form(body: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  };
}

function authorize(server: TestServer, redirect_uri: string) {
  const query = new URLSearchParams({
    client_id: "clientId",
    redirect_uri,
    state: "state",
    scope: "openid",
    response_type: AuthorizationResponseType.CODE,
  });
  return request(server, `/authorize?${query}`);
}

function location(response: Response) {
  const value = response.headers.get("location");
  if (!value) throw new Error(`No location on a ${response.status} response`);
  return value;
}

/** The same address under the other base path, as an old link would have it. */
function under(basePath: BasePath, url: string) {
  return url.replace(/^\/u2?\//, `${basePath}/`);
}

async function getPage(server: TestServer, path: string) {
  const response = await request(server, path);
  expect([response.status, response.headers.get("location")], path).toEqual([
    200,
    null,
  ]);
  const html = await response.text();
  expect(html, path).not.toContain("/u2/");
  return html;
}

/** Password login where every screen is requested under `basePath`. */
async function passwordLogin(server: TestServer, basePath: BasePath) {
  const start = await authorize(server, "https://example.com/callback");
  expect(start.status).toBe(302);
  const identifierUrl = location(start);
  expect(identifierUrl).toMatch(/^\/u\/login\/identifier\?state=/);

  await getPage(server, under(basePath, identifierUrl));
  const identified = await request(
    server,
    under(basePath, identifierUrl),
    form({ username: EMAIL }),
  );
  // The next screen comes back in place, posting to /u whichever path was used.
  expect(identified.status).toBe(200);
  const nextScreen = await identified.text();
  expect(nextScreen).not.toContain("/u2/");
  const { search } = new URL(identifierUrl, "http://localhost");
  const passwordUrl = `/u/enter-password${search}`;
  expect(nextScreen).toContain(passwordUrl);

  await getPage(server, under(basePath, passwordUrl));
  const loggedIn = await request(
    server,
    under(basePath, passwordUrl),
    form({ password: PASSWORD }),
  );
  expect(loggedIn.status).toBe(302);
  const callback = new URL(location(loggedIn));
  expect(callback.origin + callback.pathname).toBe(
    "https://example.com/callback",
  );
  expect(callback.searchParams.get("code")).toBeTruthy();
}

describe("universal login base path", () => {
  it("redirects /authorize to /u and keeps a full login there", async () => {
    await passwordLogin(await setup(), "/u");
  });

  it("completes a flow entered on /u2 without redirecting away from it", async () => {
    await passwordLogin(await setup(), "/u2");
  });

  it.each(["/u", "/u2"] as const)(
    "answers the screen API on %s with /u actions and links",
    async (basePath) => {
      const server = await setup();
      const identifierUrl = location(
        await authorize(server, "https://example.com/callback"),
      );
      const { search } = new URL(identifierUrl, "http://localhost");
      const path = `${basePath}/screen/identifier${search}`;

      const shown = await request(server, path);
      expect(shown.status).toBe(200);
      const shownBody = await shown.text();
      expect(shownBody).toContain(`/u/screen/identifier${search}`);
      expect(shownBody).not.toContain("/u2/");

      const submitted = await request(server, path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { username: EMAIL } }),
      });
      expect(submitted.status).toBe(200);
      const submittedBody = await submitted.text();
      expect(submittedBody).toContain("/u/screen/enter-password?state=");
      expect(submittedBody).not.toContain("/u2/");
    },
  );

  it("completes a password reset from an emailed /u2 link", async () => {
    const server = await setup();
    await server.env.data.connections.update(
      "tenantId",
      Strategy.USERNAME_PASSWORD,
      { options: { attributes: { email: { verification_method: "link" } } } },
    );
    const identifierUrl = location(
      await authorize(server, "https://example.com/callback"),
    );
    const { search } = new URL(identifierUrl, "http://localhost");

    const requested = await request(
      server,
      `/u/reset-password/request${search}`,
      form({ email: EMAIL }),
    );
    expect(requested.status).toBe(200);
    const link = server.getSentEmails().at(-1)?.data.passwordResetUrl;
    if (!link) throw new Error("No reset link in the email");
    const url = new URL(link);
    expect(url.pathname).toBe("/u/reset-password");

    // The same link as an email sent before the upgrade has it.
    const oldLink = `/u2/reset-password${url.search}`;
    await getPage(server, oldLink);
    const reset = await request(
      server,
      oldLink,
      form({ password: "NewPassword1!", confirm_password: "NewPassword1!" }),
    );
    expect(reset.status).toBe(302);
    expect(location(reset)).not.toContain("/u2/");

    const passwords = await server.env.data.passwords.get(
      "tenantId",
      `${USERNAME_PASSWORD_PROVIDER}|passwordUserId`,
    );
    expect(
      await bcryptjs.compare("NewPassword1!", passwords?.password ?? ""),
    ).toBe(true);
  });

  it("completes an email-verification ticket opened at its old /u2 address", async () => {
    const server = await setup();
    const client = testClient(server.managementApp, server.env);
    const response = await client.tickets["email-verification"].$post(
      {
        json: { user_id: `${USERNAME_PASSWORD_PROVIDER}|passwordUserId` },
        header: { "tenant-id": "tenantId" },
      },
      { headers: { authorization: `Bearer ${await getAdminToken()}` } },
    );
    expect(response.status).toBe(201);
    const { ticket }: { ticket: string } = await response.json();
    const url = new URL(ticket);
    expect(url.pathname).toBe("/u/tickets/email-verification");

    const opened = await request(
      server,
      `/u2/tickets/email-verification${url.search}`,
    );
    expect(opened.headers.get("location") ?? "").not.toContain("tickets");
    expect([200, 302]).toContain(opened.status);
  });

  it.each(["/u/info", "/u2/info"])(
    "accepts the server's own %s as redirect_uri",
    async (path) => {
      const server = await setup();
      await server.env.data.clients.update("tenantId", "clientId", {
        callbacks: ["https://example.com/callback"],
      });

      const response = await authorize(server, `http://localhost:3000${path}`);
      expect(response.status).toBe(302);
      expect(location(response)).toMatch(/^\/u\/login\/identifier\?/);
      expect((await request(server, path)).status).toBe(200);
    },
  );

  it.each(["/u3/info", "/u22/info", "/u2/u/info", "/info"])(
    "refuses the lookalike %s as redirect_uri",
    async (path) => {
      const server = await setup();
      await server.env.data.clients.update("tenantId", "clientId", {
        callbacks: ["https://example.com/callback"],
      });

      const response = await authorize(server, `http://localhost:3000${path}`);
      expect(response.status).toBe(400);
    },
  );

  it.each(["u", "u2"])(
    "accepts the try-connection result page under /%s",
    async (segment) => {
      const server = await setup();
      const clientId = await ensureTryConnectionClient(server.env, "tenantId");
      const query = new URLSearchParams({
        client_id: clientId,
        redirect_uri: `http://localhost:3000/${segment}/try-connection-result`,
        state: "state",
        response_type: AuthorizationResponseType.CODE,
      });

      const response = await request(server, `/authorize?${query}`);
      expect(response.status).toBe(302);
    },
  );

  it("still serves the widget bundle from /u/widget/*", async () => {
    const server = await getTestServer({
      widgetHandler: (c) => c.text(`widget ${c.req.path}`),
    });

    const response = await request(server, "/u/widget/authhero-widget.esm.js");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      "widget /u/widget/authhero-widget.esm.js",
    );
  });
});
