import { describe, it, expect } from "vitest";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

/**
 * A PATCH only writes the fields it carries. A field the request leaves out
 * keeps its stored value, even when the schema has a default for it.
 */
describe("management-api PATCH keeps fields the request leaves out", () => {
  async function setup() {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const request = async (method: string, path: string, body?: unknown) => {
      const response = await managementApp.request(
        path,
        {
          method,
          headers: {
            "tenant-id": "tenantId",
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`${method} ${path}: ${response.status} ${text}`);
      }
      const json: unknown = text ? JSON.parse(text) : undefined;
      return json;
    };

    const idOf = (value: unknown, key = "id"): string => {
      if (typeof value === "object" && value !== null && key in value) {
        const id: unknown = Reflect.get(value, key);
        if (typeof id === "string") return id;
      }
      throw new Error(`no ${key} in response`);
    };

    return { env, request, idOf };
  }

  it("connections: options", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/connections", {
        name: "oidc-conn",
        strategy: "oidc",
        options: { client_id: "client", scope: "openid email" },
      }),
    );

    await request("PATCH", `/connections/${id}`, { display_name: "Renamed" });

    const stored = await env.data.connections.get("tenantId", id);
    expect(stored?.display_name).toBe("Renamed");
    expect(stored?.options).toMatchObject({
      client_id: "client",
      scope: "openid email",
    });
  });

  it("email provider: enabled", async () => {
    const { env, request } = await setup();
    await request("PATCH", "/emails/provider", { enabled: false });

    await request("PATCH", "/emails/provider", {
      default_from_address: "noreply@example.com",
    });

    const stored = await env.data.emailProviders.get("tenantId");
    expect(stored?.default_from_address).toBe("noreply@example.com");
    expect(stored?.enabled).toBe(false);
  });

  it("flows: actions", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/flows", {
        name: "flow",
        actions: [
          {
            id: "action1",
            type: "EMAIL",
            action: "VERIFY_EMAIL",
            params: { email: "{{user.email}}" },
          },
        ],
      }),
    );

    await request("PATCH", `/flows/${id}`, { name: "renamed" });

    const stored = await env.data.flows.get("tenantId", id);
    expect(stored?.name).toBe("renamed");
    expect(stored?.actions).toHaveLength(1);
  });

  it("migration sources: enabled", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/migration-sources", {
        name: "Upstream",
        provider: "auth0",
        connection: "auth0",
        enabled: false,
        credentials: {
          domain: "tenant.auth0.com",
          client_id: "upstream-cid",
          client_secret: "secret-value",
        },
      }),
    );

    await request("PATCH", `/migration-sources/${id}`, { name: "Renamed" });

    const stored = await env.data.migrationSources?.get("tenantId", id);
    expect(stored?.name).toBe("Renamed");
    expect(stored?.enabled).toBe(false);
  });

  it("organizations: metadata", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/organizations", {
        name: "acme",
        metadata: { plan: "pro" },
      }),
    );

    await request("PATCH", `/organizations/${id}`, { display_name: "Acme" });

    const stored = await env.data.organizations.get("tenantId", id);
    expect(stored?.display_name).toBe("Acme");
    expect(stored?.metadata).toEqual({ plan: "pro" });
  });

  it("organization enabled connections: show_as_button", async () => {
    const { env, request, idOf } = await setup();
    const orgId = idOf(
      await request("POST", "/organizations", { name: "acme" }),
    );
    const connection = await env.data.connections.create("tenantId", {
      name: "org-db",
      strategy: "Username-Password-Authentication",
    });
    await request("POST", `/organizations/${orgId}/enabled_connections`, {
      connection_id: connection.id,
      show_as_button: false,
    });

    await request(
      "PATCH",
      `/organizations/${orgId}/enabled_connections/${connection.id}`,
      { assign_membership_on_login: true },
    );

    const stored = await env.data.organizationConnections.get(
      "tenantId",
      orgId,
      connection.id,
    );
    expect(stored?.assign_membership_on_login).toBe(true);
    expect(stored?.show_as_button).toBe(false);
  });

  it("prompts: identifier_first", async () => {
    const { env, request } = await setup();
    await request("PATCH", "/prompts", { identifier_first: false });

    await request("PATCH", "/prompts", {
      universal_login_experience: "classic",
    });

    const stored = await env.data.promptSettings.get("tenantId");
    expect(stored.universal_login_experience).toBe("classic");
    expect(stored.identifier_first).toBe(false);
  });

  it("proxy routes: priority", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/proxy-routes", {
        custom_domain_id: "cd_1",
        priority: 10,
        match: { path: "/*" },
        handlers: [
          { type: "http", options: { upstream_url: "https://origin.example" } },
        ],
      }),
    );

    await request("PATCH", `/proxy-routes/${id}`, {
      match: { path: "/app/*" },
    });

    const stored = await env.data.proxyRoutes?.get("tenantId", id);
    expect(stored?.match.path).toBe("/app/*");
    expect(stored?.priority).toBe(10);
  });

  it("resource servers: token lifetimes", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/resource-servers", {
        name: "api",
        identifier: "https://api.example.com",
        token_lifetime: 3600,
        token_lifetime_for_web: 600,
      }),
    );

    await request("PATCH", `/resource-servers/${id}`, { name: "renamed" });

    const stored = await env.data.resourceServers.get("tenantId", id);
    expect(stored?.name).toBe("renamed");
    expect(stored?.token_lifetime).toBe(3600);
    expect(stored?.token_lifetime_for_web).toBe(600);
  });

  it("hooks: enabled", async () => {
    const { env, request, idOf } = await setup();
    const id = idOf(
      await request("POST", "/hooks", {
        url: "https://example.com/hook",
        trigger_id: "pre-user-registration",
        enabled: true,
      }),
      "hook_id",
    );

    await request("PATCH", `/hooks/${id}`, {
      url: "https://example.com/other",
    });

    const stored = await env.data.hooks.get("tenantId", id);
    expect(stored && "url" in stored ? stored.url : undefined).toBe(
      "https://example.com/other",
    );
    expect(stored?.enabled).toBe(true);
  });

  it("email templates: enabled", async () => {
    const { env, request } = await setup();
    await request("POST", "/email-templates", {
      template: "reset_email",
      body: "<p>Reset {{ url }}</p>",
      from: "noreply@example.com",
      subject: "Reset your password",
      syntax: "liquid",
      enabled: false,
      includeEmailInRedirect: true,
    });

    await request("PATCH", "/email-templates/reset_email", {
      subject: "Reset it",
    });

    const stored = await env.data.emailTemplates.get("tenantId", "reset_email");
    expect(stored?.subject).toBe("Reset it");
    expect(stored?.enabled).toBe(false);
    expect(stored?.includeEmailInRedirect).toBe(true);
  });
});
