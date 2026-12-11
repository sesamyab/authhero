import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

describe("emailProviders", () => {
  it("should set and get a email provider", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);

    const token = await getAdminToken();

    // Delete the default email provider created by test setup
    await env.data.emailProviders.remove("tenantId");

    // Auth0 returns 200 with an empty object when no provider is configured.
    const emptyEmailProviderResponse =
      await managementClient.email.providers.$get(
        {
          header: {
            "tenant-id": "tenantId",
          },
        },
        {
          headers: {
            authorization: `Bearer ${token}`,
          },
        },
      );
    expect(emptyEmailProviderResponse.status).toBe(200);
    expect(await emptyEmailProviderResponse.json()).toEqual({});

    // Set the email provider
    const createEmailProviderResponse =
      await managementClient.email.providers.$post(
        {
          header: {
            "tenant-id": "tenantId",
          },
          json: {
            name: "sendgrid",
            credentials: {
              api_key: "apiKey",
            },
          },
        },
        {
          headers: {
            authorization: `Bearer ${token}`,
          },
        },
      );

    expect(createEmailProviderResponse.status).toBe(201);

    // Update the provider
    const updateEmailProviderResponse =
      await managementClient.email.providers.$patch(
        {
          header: {
            "tenant-id": "tenantId",
          },
          json: {
            name: "mailgun",
          },
        },
        {
          headers: {
            authorization: `Bearer ${token}`,
          },
        },
      );

    expect(updateEmailProviderResponse.status).toBe(200);

    // Get the email provider
    const emailProviderResponse = await managementClient.email.providers.$get(
      {
        header: {
          "tenant-id": "tenantId",
        },
      },
      {
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    );

    expect(emailProviderResponse.status).toBe(200);
    const emailProvider = await emailProviderResponse.json();

    // Switching the provider does not carry the previous provider's
    // write-only credentials over.
    expect(emailProvider).toMatchObject({ name: "mailgun", enabled: true });
    expect(emailProvider.credentials).toEqual({});
    expect(
      (await env.data.emailProviders.get("tenantId"))?.credentials,
    ).toEqual({});
  });

  it("returns 409 on POST when a provider is already configured", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.emailProviders.remove("tenantId");

    const first = await managementClient.email.providers.$post(
      {
        header: { "tenant-id": "tenantId" },
        json: {
          name: "sendgrid",
          credentials: { api_key: "apiKey" },
        },
      },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(first.status).toBe(201);

    const second = await managementClient.email.providers.$post(
      {
        header: { "tenant-id": "tenantId" },
        json: {
          name: "mailgun",
          credentials: { api_key: "apiKey", domain: "mg.example.com" },
        },
      },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(second.status).toBe(409);
  });

  it("returns 404 on PATCH when no provider is configured", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.emailProviders.remove("tenantId");

    const res = await managementClient.email.providers.$patch(
      {
        header: { "tenant-id": "tenantId" },
        json: { name: "mailgun" },
      },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(404);
  });

  it("DELETE removes the provider and returns 204; subsequent GET is 200 with empty body", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // Default provider is seeded by the test server, so DELETE should succeed.
    const deleted = await managementClient.email.providers.$delete(
      { header: { "tenant-id": "tenantId" } },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(deleted.status).toBe(204);

    const get = await managementClient.email.providers.$get(
      { header: { "tenant-id": "tenantId" } },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({});
  });

  it("DELETE returns 404 when no provider is configured", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.emailProviders.remove("tenantId");

    const res = await managementClient.email.providers.$delete(
      { header: { "tenant-id": "tenantId" } },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(404);
  });
});

describe("emailProviders write-only credentials", () => {
  async function setup(args: Parameters<typeof getTestServer>[0] = {}) {
    const { managementApp, env } = await getTestServer(args);
    const token = await getAdminToken();
    await env.data.emailProviders.remove("tenantId");

    const send = async (method: "GET" | "POST" | "PATCH", body?: unknown) => {
      const response = await managementApp.request(
        "/email/providers",
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": "tenantId",
            ...(body ? { "content-type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );
      const json: Record<string, unknown> = await response.json();
      return { status: response.status, json };
    };

    const stored = async () =>
      (await env.data.emailProviders.get("tenantId"))?.credentials;

    return { env, send, stored };
  }

  const SMTP = {
    name: "smtp",
    credentials: {
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_user: "mailer",
      smtp_pass: "a-long-smtp-password-value",
    },
  };

  it("returns settings and a hint instead of the write-only fields", async () => {
    const { send } = await setup();

    const created = await send("POST", SMTP);
    expect(created.status).toBe(201);
    const expected = {
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_user: "mailer",
      smtp_pass_hint: "a-lo••••••••",
    };
    expect(created.json.credentials).toEqual(expected);

    const got = await send("GET");
    expect(got.json.credentials).toEqual(expected);
    expect(JSON.stringify(got.json)).not.toContain("smtp-password");

    const patched = await send("PATCH", { enabled: false });
    expect(patched.json.credentials).toEqual(expected);
    expect(JSON.stringify(patched.json)).not.toContain("smtp-password");
  });

  it("treats every field of an unknown provider as write-only", async () => {
    const { send, stored } = await setup();

    const created = await send("POST", {
      name: "acme-mailer",
      credentials: { endpoint: "https://mail.example.com", token: "tok-123" },
    });
    expect(created.status).toBe(201);
    expect(created.json.credentials).toEqual({
      endpoint_hint: "http••••••••",
      token_hint: "••••••••",
    });
    expect(await stored()).toEqual({
      endpoint: "https://mail.example.com",
      token: "tok-123",
    });
  });

  it("keeps stored secrets when a save sends the response back", async () => {
    const { send, stored } = await setup();
    await send("POST", SMTP);

    const loaded = await send("GET");
    const credentials = {
      ...(loaded.json.credentials as Record<string, unknown>),
      smtp_pass: "",
      smtp_user: "renamed",
    };
    const saved = await send("PATCH", { ...loaded.json, credentials });
    expect(saved.status).toBe(200);

    expect(await stored()).toEqual({
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_user: "renamed",
      smtp_pass: "a-long-smtp-password-value",
    });
  });

  it("never stores a hint sent back as the secret", async () => {
    const { send, stored } = await setup();
    await send("POST", SMTP);

    const saved = await send("PATCH", {
      credentials: {
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_user: "mailer",
        smtp_pass: "a-lo••••••••",
      },
    });
    expect(saved.status).toBe(200);
    expect((await stored())?.smtp_pass).toBe("a-long-smtp-password-value");
  });

  it("requires the secret again when the destination changes", async () => {
    const { send, stored } = await setup();
    await send("POST", SMTP);

    const redirected = await send("PATCH", {
      credentials: {
        smtp_host: "smtp.other.example",
        smtp_port: 587,
        smtp_user: "mailer",
      },
    });
    expect(redirected.status).toBe(400);
    expect(redirected.json).toMatchObject({
      statusCode: 400,
      error: "Bad Request",
      errorCode: "invalid_body",
    });
    expect(String(redirected.json.message)).toContain("credentials.smtp_pass");
    expect((await stored())?.smtp_host).toBe("smtp.example.com");

    const withSecret = await send("PATCH", {
      credentials: {
        smtp_host: "smtp.other.example",
        smtp_port: 587,
        smtp_user: "mailer",
        smtp_pass: "new-password",
      },
    });
    expect(withSecret.status).toBe(200);
    expect(await stored()).toMatchObject({
      smtp_host: "smtp.other.example",
      smtp_pass: "new-password",
    });
  });

  it("requires the secrets again when an unknown provider field changes", async () => {
    const { send } = await setup();
    await send("POST", {
      name: "acme-mailer",
      credentials: { endpoint: "https://mail.example.com", token: "tok-123" },
    });

    const redirected = await send("PATCH", {
      credentials: { endpoint: "https://elsewhere.example" },
    });
    expect(redirected.status).toBe(400);
  });

  it("does not carry secrets over to another provider", async () => {
    const { send, stored } = await setup();
    await send("POST", SMTP);

    const switched = await send("PATCH", {
      name: "mailgun",
      credentials: { domain: "mg.example.com", region: "eu" },
    });
    expect(switched.status).toBe(200);
    expect(await stored()).toEqual({ domain: "mg.example.com", region: "eu" });
  });

  it("keeps the secret when only routing-safe fields change", async () => {
    const { send, stored } = await setup();
    await send("POST", {
      name: "ses",
      credentials: {
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "secret-access-key-value",
        region: "eu-west-1",
      },
    });

    const rotated = await send("PATCH", {
      credentials: { accessKeyId: "AKIDOTHER", region: "eu-west-1" },
    });
    expect(rotated.status).toBe(200);
    expect(rotated.json.credentials).toEqual({
      accessKeyId: "AKIDOTHER",
      region: "eu-west-1",
      secretAccessKey_hint: "secr••••••••",
    });
    expect((await stored())?.secretAccessKey).toBe("secret-access-key-value");

    const moved = await send("PATCH", {
      credentials: { accessKeyId: "AKIDOTHER", region: "us-east-1" },
    });
    expect(moved.status).toBe(400);
  });

  it("does not resolve providers or fields to inherited properties", async () => {
    const { env, send, stored } = await setup();

    const created = await send("POST", {
      name: "constructor",
      credentials: { token: "tok-123" },
    });
    expect(created.status).toBe(201);
    expect(created.json.credentials).toEqual({ token_hint: "••••••••" });

    await env.data.emailProviders.update("tenantId", {
      name: "smtp",
      credentials: {
        smtp_host: "smtp.example.com",
        toString: "stored-field-value",
      },
    });
    const kept = await send("PATCH", {
      credentials: { smtp_host: "smtp.example.com", smtp_user: "mailer" },
    });
    expect(kept.status).toBe(200);
    expect(await stored()).toEqual({
      smtp_host: "smtp.example.com",
      smtp_user: "mailer",
      toString: "stored-field-value",
    });
  });

  it("leaves credential values out of the audit events", async () => {
    const { env, send } = await setup({ outbox: true });
    const events: unknown[] = [];
    const outbox = env.data.outbox!;
    const originalCreate = outbox.create.bind(outbox);
    outbox.create = async (tenantId, event) => {
      events.push(event);
      return originalCreate(tenantId, event);
    };

    await send("POST", SMTP);
    await send("PATCH", {
      credentials: { ...SMTP.credentials, smtp_pass: "another-password" },
    });

    expect(events.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("smtp-password");
    expect(serialized).not.toContain("another-password");
  });
});
