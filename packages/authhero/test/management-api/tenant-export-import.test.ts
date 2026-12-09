import { describe, it, expect } from "vitest";
import { getAdminToken, createToken } from "../helpers/token";
import { getTestServer } from "../helpers/test-server";

async function gunzip(buffer: ArrayBuffer): Promise<string> {
  const stream = new Blob([buffer])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}

describe("GET /tenant-data/export", () => {
  it("returns a gzipped JSON-lines export of the tenant", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const res = await managementApp.request(
      "/tenant-data/export",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");

    const text = await gunzip(await res.arrayBuffer());
    const entities = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).entity);

    expect(entities).toContain("tenants");
    expect(entities).toContain("clients");
  });

  it("returns an uncompressed NDJSON export when gzip=false", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const res = await managementApp.request(
      "/tenant-data/export?gzip=false",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");

    const text = await res.text();
    const entities = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).entity);

    expect(entities).toContain("tenants");
    expect(entities).toContain("clients");
  });

  it("returns 500 (not a corrupt 200) when the export fails before the first row", async () => {
    // Hit the full app so the root onError converts the thrown HTTPException
    // into a 500 response (the management app deliberately rethrows >=500s).
    const { app, env } = await getTestServer();
    const token = await getAdminToken();

    // The export streams, so status is committed before any row is produced.
    // A throw on the very first adapter call must surface as a real error
    // rather than a 200 with a truncated 10-byte gzip header.
    env.data.tenants.get = async () => {
      throw new Error("boom");
    };

    const res = await app.request(
      "/api/v2/tenant-data/export",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(500);
  });

  it("returns 500 (not a truncated 200) when the export fails partway through", async () => {
    const { app, env } = await getTestServer();
    const token = await getAdminToken();

    // Fails on a later entity, after the tenants row already succeeded.
    // Rows within the prefetch window are pulled before the response commits,
    // so this must be a real 500 rather than a 200 with a 10-byte gzip header.
    env.data.clients.list = async () => {
      throw new Error("boom");
    };

    const res = await app.request(
      "/api/v2/tenant-data/export",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(500);
  });

  it("streams complete exports larger than the prefetch window", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    // Serve more rows than the 1000-line prefetch window so the tail is
    // produced by the live iterator after the response has committed.
    const totalUsers = 1200;
    env.data.users.list = async (_tenantId, params) => {
      const page = params?.page ?? 0;
      const perPage = params?.per_page ?? 50;
      const start = page * perPage;
      const users = Array.from(
        { length: Math.max(0, Math.min(perPage, totalUsers - start)) },
        (_, i) => ({
          user_id: `auth2|bulk${start + i}`,
          email: `bulk${start + i}@example.com`,
          email_verified: true,
          provider: "auth2",
          connection: "Username-Password-Authentication",
          is_social: false,
          login_count: 0,
          created_at: "2020-01-01T00:00:00.000Z",
          updated_at: "2020-01-01T00:00:00.000Z",
        }),
      );
      return { users, start, limit: perPage, length: users.length };
    };
    // Skip the per-user fan-out lookups so the test stays fast.
    env.data.authenticationMethods.list = async () => [];
    env.data.userRoles.list = async () => [];
    env.data.userPermissions.list = async () => [];

    const res = await managementApp.request(
      "/tenant-data/export",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(200);
    const text = await gunzip(await res.arrayBuffer());
    const userLines = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((line) => line.entity === "users");
    expect(userLines).toHaveLength(totalUsers);
  });

  it("rejects include_password_hashes without the elevated scope", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const res = await managementApp.request(
      "/tenant-data/export?include_password_hashes=true",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(403);
  });

  it("allows include_password_hashes with the elevated scope", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await createToken({
      permissions: ["read:tenant_data", "read:user_password_hashes"],
    });

    const res = await managementApp.request(
      "/tenant-data/export?include_password_hashes=true",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      env,
    );

    expect(res.status).toBe(200);
  });
});

describe("POST /tenant-data/import", () => {
  it("imports plain JSON-lines and preserves ids + timestamps", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const body =
      JSON.stringify({
        entity: "clients",
        data: {
          client_id: "http-imported",
          name: "HTTP Imported",
          created_at: "2020-01-01T00:00:00.000Z",
          updated_at: "2020-01-01T00:00:00.000Z",
        },
      }) + "\n";

    const res = await managementApp.request(
      "/tenant-data/import",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/x-ndjson",
        },
        body,
      },
      env,
    );

    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.counts.clients).toBe(1);
    expect(result.errors).toEqual([]);

    const client = await env.data.clients.get("tenantId", "http-imported");
    expect(client?.client_id).toBe("http-imported");
    expect(client?.created_at).toBe("2020-01-01T00:00:00.000Z");
  });

  it("returns 400 for a corrupt gzip body instead of a 500", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    // gzip magic bytes (0x1f 0x8b) followed by garbage — decompression fails.
    const body = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02, 0x03]);

    const res = await managementApp.request(
      "/tenant-data/import",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/gzip",
        },
        body,
      },
      env,
    );

    expect(res.status).toBe(400);
  });

  it("accepts a gzipped JSON-lines body", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const body = await gzip(
      JSON.stringify({
        entity: "clients",
        data: {
          client_id: "gz-imported",
          name: "Gzip Imported",
          created_at: "2021-02-03T04:05:06.000Z",
          updated_at: "2021-02-03T04:05:06.000Z",
        },
      }) + "\n",
    );

    const res = await managementApp.request(
      "/tenant-data/import",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/gzip",
        },
        body,
      },
      env,
    );

    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.counts.clients).toBe(1);

    const client = await env.data.clients.get("tenantId", "gz-imported");
    expect(client?.created_at).toBe("2021-02-03T04:05:06.000Z");
  });
});

describe("user role scopes in export and import", () => {
  it("keeps an organization role organization-scoped through a round trip", async () => {
    const source = await getTestServer();
    const token = await getAdminToken();
    const { data } = source.env;
    await data.users.create("tenantId", {
      user_id: "auth0|scoped-roles",
      email: "scoped-roles@example.com",
      email_verified: true,
      provider: "auth0",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    const organization = await data.organizations.create("tenantId", {
      name: "acme",
    });
    await data.userOrganizations.create("tenantId", {
      user_id: "auth0|scoped-roles",
      organization_id: organization.id,
    });
    const tenantRole = await data.roles.create("tenantId", { name: "tenant" });
    const orgRole = await data.roles.create("tenantId", { name: "org" });
    await data.userRoles.create(
      "tenantId",
      "auth0|scoped-roles",
      tenantRole.id,
      "",
    );
    await data.userRoles.create(
      "tenantId",
      "auth0|scoped-roles",
      orgRole.id,
      organization.id,
    );

    const exported = await source.managementApp.request(
      "/tenant-data/export?gzip=false",
      {
        headers: { authorization: `Bearer ${token}`, "tenant-id": "tenantId" },
      },
      source.env,
    );
    expect(exported.status).toBe(200);
    const lines = (await exported.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const userRoleLines = lines
      .filter((line) => line.entity === "user_roles")
      .map((line) => line.data);
    expect(userRoleLines).toEqual(
      expect.arrayContaining([
        { user_id: "auth0|scoped-roles", role_id: tenantRole.id },
        {
          user_id: "auth0|scoped-roles",
          role_id: orgRole.id,
          organization_id: organization.id,
        },
      ]),
    );

    const target = await getTestServer();
    const body =
      lines
        .filter((line) =>
          [
            "roles",
            "organizations",
            "users",
            "user_organizations",
            "user_roles",
          ].includes(line.entity),
        )
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n";
    const imported = await target.managementApp.request(
      "/tenant-data/import",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/x-ndjson",
        },
        body,
      },
      target.env,
    );
    expect(imported.status).toBe(200);

    const ids = async (organizationId: string) =>
      (
        await target.env.data.userRoles.list(
          "tenantId",
          "auth0|scoped-roles",
          undefined,
          organizationId,
        )
      ).map((role) => role.id);
    expect(await ids("")).toEqual([tenantRole.id]);
    expect(await ids(organization.id)).toEqual([orgRole.id]);
  });
});
