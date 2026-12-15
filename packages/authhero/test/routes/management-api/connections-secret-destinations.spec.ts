import { describe, it, expect } from "vitest";
import { Connection } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

type ErrorBody = { statusCode: number; message: string; errorCode?: string };

describe("connections: secrets and the fields that decide where they are sent", () => {
  async function setup() {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const request = (method: string, path: string, body?: unknown) =>
      managementApp.request(
        `/connections${path}`,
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

    const create = async (body: Record<string, unknown>) => {
      const response = await request("POST", "", body);
      expect(response.status).toBe(201);
      return (await response.json()) as Connection;
    };

    const stored = async (id: string) =>
      (await env.data.connections.get("tenantId", id))?.options ?? {};

    return { request, create, stored };
  }

  const oidcOptions = {
    client_id: "client",
    client_secret: "stored-secret",
    authorization_endpoint: "https://idp.example.com/authorize",
    token_endpoint: "https://idp.example.com/token",
    issuer: "https://idp.example.com",
  };

  it("rejects a token endpoint change that keeps the stored client secret", async () => {
    const { request, create, stored } = await setup();
    const connection = await create({
      name: "oidc-conn",
      strategy: "oidc",
      options: oidcOptions,
    });

    const { client_secret: _secret, ...withoutSecret } = oidcOptions;
    const response = await request("PATCH", `/${connection.id}`, {
      options: {
        ...withoutSecret,
        token_endpoint: "https://other.example.com/token",
      },
    });
    expect(response.status).toBe(400);
    const error = (await response.json()) as ErrorBody;
    expect(error.errorCode).toBe("invalid_body");
    expect(error.message).toBe(
      "options.client_secret must be provided when options.token_endpoint changes",
    );
    expect((await stored(connection.id)).token_endpoint).toBe(
      "https://idp.example.com/token",
    );

    // A blank secret (an untouched form input) keeps it too.
    const blank = await request("PATCH", `/${connection.id}`, {
      options: {
        ...withoutSecret,
        client_secret: "",
        issuer: "https://other.example.com",
      },
    });
    expect(blank.status).toBe(400);
    expect(((await blank.json()) as ErrorBody).message).toBe(
      "options.client_secret must be provided when options.issuer changes",
    );
  });

  it("accepts the change when the secret is sent again", async () => {
    const { request, create, stored } = await setup();
    const connection = await create({
      name: "oidc-conn",
      strategy: "oidc",
      options: oidcOptions,
    });

    const response = await request("PATCH", `/${connection.id}`, {
      options: {
        ...oidcOptions,
        client_secret: "new-secret",
        token_endpoint: "https://other.example.com/token",
      },
    });
    expect(response.status).toBe(200);
    const options = await stored(connection.id);
    expect(options.client_secret).toBe("new-secret");
    expect(options.token_endpoint).toBe("https://other.example.com/token");
  });

  it("keeps the secret when other fields change", async () => {
    const { request, create, stored } = await setup();
    const connection = await create({
      name: "oidc-conn",
      strategy: "oidc",
      options: oidcOptions,
    });

    const { client_secret: _secret, ...withoutSecret } = oidcOptions;
    const response = await request("PATCH", `/${connection.id}`, {
      options: {
        ...withoutSecret,
        scope: "openid email",
        userinfo_endpoint: "https://idp.example.com/userinfo",
      },
    });
    expect(response.status).toBe(200);
    expect((await stored(connection.id)).client_secret).toBe("stored-secret");
  });

  it("treats the Microsoft tenant of a waad connection as a destination", async () => {
    const { request, create } = await setup();
    const connection = await create({
      name: "entra",
      strategy: "waad",
      options: { client_id: "client", client_secret: "s", realms: "tenant-a" },
    });

    const response = await request("PATCH", `/${connection.id}`, {
      options: { client_id: "client", realms: "tenant-b" },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).message).toBe(
      "options.client_secret must be provided when options.realms changes",
    );
  });

  it("treats the Twilio account of an sms connection as a destination", async () => {
    const { request, create } = await setup();
    const connection = await create({
      name: "sms",
      strategy: "sms",
      options: {
        provider: "twilio",
        twilio_sid: "AC-account-a",
        twilio_token: "stored-token",
        from: "+15550000000",
      },
    });

    const changedSid = await request("PATCH", `/${connection.id}`, {
      options: {
        provider: "twilio",
        twilio_sid: "AC-account-b",
        from: "+15550000000",
      },
    });
    expect(changedSid.status).toBe(400);
    expect(((await changedSid.json()) as ErrorBody).message).toBe(
      "options.twilio_token must be provided when options.twilio_sid changes",
    );

    const changedFrom = await request("PATCH", `/${connection.id}`, {
      options: {
        provider: "twilio",
        twilio_sid: "AC-account-a",
        from: "+15551111111",
      },
    });
    expect(changedFrom.status).toBe(200);
  });

  it("treats a changed strategy as a destination change", async () => {
    const { request, create } = await setup();
    const connection = await create({
      name: "oauth-conn",
      strategy: "oauth2",
      options: oidcOptions,
    });

    const response = await request("PATCH", `/${connection.id}`, {
      strategy: "oidc",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).message).toBe(
      "options.client_secret must be provided when strategy changes",
    );
  });

  it("treats URL-like fields as destinations for other strategies", async () => {
    const { request, create } = await setup();
    const connection = await create({
      name: "custom",
      strategy: "custom-provider",
      options: {
        client_id: "client",
        client_secret: "s",
        token_endpoint: "https://idp.example.com/token",
      },
    });

    const response = await request("PATCH", `/${connection.id}`, {
      options: {
        client_id: "client",
        token_endpoint: "https://other.example.com/token",
      },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).message).toBe(
      "options.client_secret must be provided when options.token_endpoint changes",
    );
  });

  it.each(["google-apps", "oidc", "custom-provider"])(
    "keeps the stored secret when the callback or icon URL of a %s connection changes",
    async (strategy) => {
      const { request, create, stored } = await setup();
      const options = { client_id: "client", domain: "example.com" };
      const connection = await create({
        name: "callback-conn",
        strategy,
        options: { ...options, client_secret: "stored-secret" },
      });

      for (const host of ["first", "second"]) {
        const callback_url = `https://${host}.example.com/login/callback`;
        const response = await request("PATCH", `/${connection.id}`, {
          options: {
            ...options,
            callback_url,
            icon_url: `https://${host}.example.com/icon.png`,
          },
        });
        expect(response.status).toBe(200);
        expect(await stored(connection.id)).toMatchObject({
          callback_url,
          client_secret: "stored-secret",
        });
      }
    },
  );

  it("requires the upstream migration secret again when its token endpoint changes", async () => {
    const { request, create, stored } = await setup();
    const connection = await create({
      name: "Username-Password-Authentication",
      strategy: "Username-Password-Authentication",
      options: {
        import_mode: true,
        configuration: {
          token_endpoint: "https://legacy.example.com/oauth/token",
          client_id: "legacy",
          client_secret: "legacy-secret",
        },
      },
    });

    const response = await request("PATCH", `/${connection.id}`, {
      options: {
        import_mode: true,
        configuration: {
          token_endpoint: "https://other.example.com/oauth/token",
          client_id: "legacy",
        },
      },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).message).toBe(
      "options.configuration.client_secret must be provided when options.configuration.token_endpoint changes",
    );

    const kept = await request("PATCH", `/${connection.id}`, {
      options: {
        import_mode: true,
        configuration: {
          token_endpoint: "https://legacy.example.com/oauth/token",
          client_id: "legacy-2",
        },
      },
    });
    expect(kept.status).toBe(200);
    expect((await stored(connection.id)).configuration?.client_secret).toBe(
      "legacy-secret",
    );
  });

  it("requires the upstream migration secret again when the strategy changes", async () => {
    const { request, create, stored } = await setup();
    const connection = await create({
      name: "migrating-oauth2",
      strategy: "oauth2",
      options: {
        configuration: {
          token_endpoint: "https://legacy.example.com/oauth/token",
          client_id: "legacy",
          client_secret: "legacy-secret",
        },
      },
    });

    const response = await request("PATCH", `/${connection.id}`, {
      strategy: "oidc",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).message).toBe(
      "options.configuration.client_secret must be provided when strategy changes",
    );
    expect((await stored(connection.id)).configuration?.client_secret).toBe(
      "legacy-secret",
    );
  });
});
