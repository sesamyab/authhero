import { describe, it, expect, beforeEach } from "vitest";
import { getTestServer } from "../helpers/test-server";

describe("SCIM adapters", () => {
  let data: ReturnType<typeof getTestServer>["data"];
  const tenantId = "test-tenant";
  const otherTenant = "other-tenant";
  const connectionId = "con_123";

  beforeEach(() => {
    data = getTestServer().data;
  });

  describe("scimConfigurations", () => {
    it("creates and gets a configuration", async () => {
      const created = await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [{ scim: "userName", auth0: "email" }],
      });
      expect(created.connection_id).toBe(connectionId);
      expect(created.mapping).toEqual([{ scim: "userName", auth0: "email" }]);
      expect(created.created_at).toBeTruthy();

      const fetched = await data.scimConfigurations!.get(
        tenantId,
        connectionId,
      );
      expect(fetched).not.toBeNull();
      expect(fetched!.user_id_attribute).toBe("externalId");
      expect(fetched!.mapping).toEqual([{ scim: "userName", auth0: "email" }]);
    });

    it("is tenant-scoped on get", async () => {
      await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [],
      });
      expect(
        await data.scimConfigurations!.get(otherTenant, connectionId),
      ).toBeNull();
    });

    it("lets two tenants configure the same connection id", async () => {
      await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [],
      });
      await data.scimConfigurations!.create(otherTenant, {
        connection_id: connectionId,
        user_id_attribute: "userName",
        mapping: [],
      });

      expect(
        (await data.scimConfigurations!.get(tenantId, connectionId))!
          .user_id_attribute,
      ).toBe("externalId");
      expect(
        (await data.scimConfigurations!.get(otherTenant, connectionId))!
          .user_id_attribute,
      ).toBe("userName");
    });

    it("updates mapping and user_id_attribute", async () => {
      await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [],
      });
      const ok = await data.scimConfigurations!.update(tenantId, connectionId, {
        user_id_attribute: "userName",
        mapping: [{ scim: "name.givenName", auth0: "given_name" }],
      });
      expect(ok).toBe(true);

      const fetched = await data.scimConfigurations!.get(
        tenantId,
        connectionId,
      );
      expect(fetched!.user_id_attribute).toBe("userName");
      expect(fetched!.mapping).toEqual([
        { scim: "name.givenName", auth0: "given_name" },
      ]);
    });

    it("update/remove return false for missing rows", async () => {
      expect(
        await data.scimConfigurations!.update(tenantId, "nope", {
          mapping: [],
        }),
      ).toBe(false);
      expect(await data.scimConfigurations!.remove(tenantId, "nope")).toBe(
        false,
      );
    });

    it("removes a configuration", async () => {
      await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [],
      });
      expect(
        await data.scimConfigurations!.remove(tenantId, connectionId),
      ).toBe(true);
      expect(
        await data.scimConfigurations!.get(tenantId, connectionId),
      ).toBeNull();
    });
  });

  describe("scimTokens", () => {
    it("creates, gets by id and by hash", async () => {
      const created = await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "hash_abc",
        scopes: ["read:users", "write:users"],
      });
      expect(created.token_id).toBe("tok_1");
      expect(created.scopes).toEqual(["read:users", "write:users"]);
      expect(created.last_used_at).toBeUndefined();

      const byId = await data.scimTokens!.get(tenantId, "tok_1");
      expect(byId!.token_hash).toBe("hash_abc");

      const byHash = await data.scimTokens!.getByHash(tenantId, "hash_abc");
      expect(byHash!.token_id).toBe("tok_1");
    });

    it("does not leak tokens across tenants via hash", async () => {
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "hash_abc",
        scopes: [],
      });
      expect(
        await data.scimTokens!.getByHash(otherTenant, "hash_abc"),
      ).toBeNull();
    });

    it("lets two tenants hold the same token id", async () => {
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "hash_abc",
        scopes: [],
      });
      await data.scimTokens!.create(otherTenant, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "hash_xyz",
        scopes: [],
      });

      expect((await data.scimTokens!.get(tenantId, "tok_1"))!.token_hash).toBe(
        "hash_abc",
      );
      expect(
        (await data.scimTokens!.get(otherTenant, "tok_1"))!.token_hash,
      ).toBe("hash_xyz");
    });

    it("lists by connection and marks used", async () => {
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "h1",
        scopes: [],
      });
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_2",
        connection_id: connectionId,
        token_hash: "h2",
        scopes: [],
      });
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_3",
        connection_id: "con_other",
        token_hash: "h3",
        scopes: [],
      });

      const list = await data.scimTokens!.listByConnection(
        tenantId,
        connectionId,
      );
      expect(list.map((t) => t.token_id).sort()).toEqual(["tok_1", "tok_2"]);

      const usedAt = new Date().toISOString();
      expect(await data.scimTokens!.markUsed(tenantId, "tok_1", usedAt)).toBe(
        true,
      );
      const fetched = await data.scimTokens!.get(tenantId, "tok_1");
      expect(fetched!.last_used_at).toBe(usedAt);
    });

    it("removes a token", async () => {
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "h1",
        scopes: [],
      });
      expect(await data.scimTokens!.remove(tenantId, "tok_1")).toBe(true);
      expect(await data.scimTokens!.get(tenantId, "tok_1")).toBeNull();
    });
  });

  describe("scimExternalIds", () => {
    it("creates and looks up by external id and user id", async () => {
      await data.scimExternalIds!.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|1",
      });

      const byExternal = await data.scimExternalIds!.getByExternalId(
        tenantId,
        connectionId,
        "ext-1",
      );
      expect(byExternal!.user_id).toBe("auth0|1");

      const byUser = await data.scimExternalIds!.getByUserId(
        tenantId,
        connectionId,
        "auth0|1",
      );
      expect(byUser!.external_id).toBe("ext-1");
    });

    it("scopes lookups to the connection", async () => {
      await data.scimExternalIds!.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|1",
      });
      expect(
        await data.scimExternalIds!.getByExternalId(
          tenantId,
          "con_other",
          "ext-1",
        ),
      ).toBeNull();
    });

    it("lets two tenants map the same connection and external id", async () => {
      await data.scimExternalIds!.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|1",
      });
      await data.scimExternalIds!.create(otherTenant, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|2",
      });

      expect(
        (await data.scimExternalIds!.getByExternalId(
          tenantId,
          connectionId,
          "ext-1",
        ))!.user_id,
      ).toBe("auth0|1");
      expect(
        (await data.scimExternalIds!.getByExternalId(
          otherTenant,
          connectionId,
          "ext-1",
        ))!.user_id,
      ).toBe("auth0|2");
    });

    it("removes a mapping", async () => {
      await data.scimExternalIds!.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|1",
      });
      expect(
        await data.scimExternalIds!.remove(tenantId, connectionId, "auth0|1"),
      ).toBe(true);
      expect(
        await data.scimExternalIds!.getByUserId(
          tenantId,
          connectionId,
          "auth0|1",
        ),
      ).toBeNull();
    });

    it("removes a mapping as orphaned only when its user is gone", async () => {
      const adapter = data.scimExternalIds!;
      for (const id of [tenantId, otherTenant]) {
        await data.tenants.create({
          id,
          friendly_name: id,
          audience: "https://example.com",
          sender_email: "login@example.com",
          sender_name: "Sender",
        });
      }
      const user = {
        user_id: "samlp|corp|alice",
        provider: "samlp",
        connection: "corp",
        email_verified: true,
        is_social: false,
      };
      await data.users.create(tenantId, user);
      // The same id in another tenant, where the user is gone.
      for (const id of [tenantId, otherTenant]) {
        await adapter.create(id, {
          connection_id: connectionId,
          external_id: "ext-1",
          user_id: user.user_id,
        });
      }

      expect(
        await adapter.removeOrphaned(tenantId, connectionId, user.user_id),
      ).toBe(false);
      expect(
        await adapter.getByUserId(tenantId, connectionId, user.user_id),
      ).toMatchObject({ external_id: "ext-1" });

      expect(
        await adapter.removeOrphaned(otherTenant, "con_other", user.user_id),
      ).toBe(false);
      expect(
        await adapter.removeOrphaned(otherTenant, connectionId, user.user_id),
      ).toBe(true);
      expect(
        await adapter.getByUserId(otherTenant, connectionId, user.user_id),
      ).toBeNull();

      await data.users.remove(tenantId, user.user_id);
      expect(
        await adapter.getByUserId(tenantId, connectionId, user.user_id),
      ).toBeNull();
      // A mapping whose user doesn't exist.
      await adapter.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: user.user_id,
      });
      expect(
        await adapter.removeOrphaned(tenantId, connectionId, user.user_id),
      ).toBe(true);
    });
  });

  describe("custom attribute mapping storage", () => {
    const ENT = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
    const mapping = [
      { scim: "userName", auth0: "username" },
      { scim: 'emails[type eq "work"].value', auth0: "email" },
      { scim: `${ENT}:department`, auth0: "app_metadata.org.department" },
      { scim: "roles", auth0: "app_metadata.roles" },
      { scim: "preferredLanguage", auth0: "user_metadata.language" },
      { scim: "active", auth0: "blocked" },
    ];

    it("stores a custom mapping verbatim and in order", async () => {
      await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping,
      });
      expect(
        (await data.scimConfigurations!.get(tenantId, connectionId))!.mapping,
      ).toEqual(mapping);

      const reordered = [...mapping].reverse();
      await data.scimConfigurations!.update(tenantId, connectionId, {
        mapping: reordered,
      });
      expect(
        (await data.scimConfigurations!.get(tenantId, connectionId))!.mapping,
      ).toEqual(reordered);
    });

    it("round-trips the user fields a mapping writes", async () => {
      await data.tenants.create({
        id: tenantId,
        friendly_name: tenantId,
        audience: "https://example.com",
        sender_email: "admin@example.com",
        sender_name: tenantId,
      });
      await data.users.create(tenantId, {
        user_id: "oidc|scim-1",
        username: "alice",
        email: "alice@example.com",
        given_name: "Alice",
        family_name: "Smith",
        email_verified: true,
        provider: "oidc",
        connection: "okta",
        is_social: false,
        app_metadata: { plan: "pro" },
      });

      // What the SCIM routes write for a custom mapping: nested metadata
      // merged into the existing bag, and "" for a removed root attribute.
      await data.users.update(tenantId, "oidc|scim-1", {
        family_name: "",
        blocked: true,
        app_metadata: {
          plan: "pro",
          org: { department: "R&D" },
          roles: [{ value: "admin" }, { value: "auditor" }],
        },
        user_metadata: { language: "sv" },
      });

      const stored = await data.users.get(tenantId, "oidc|scim-1");
      expect(stored).toMatchObject({
        username: "alice",
        email: "alice@example.com",
        given_name: "Alice",
        blocked: true,
        app_metadata: {
          plan: "pro",
          org: { department: "R&D" },
          roles: [{ value: "admin" }, { value: "auditor" }],
        },
        user_metadata: { language: "sv" },
      });
      // Cleared: read back as empty, never the old value.
      expect(stored!.family_name ?? "").toBe("");
    });
  });
});
