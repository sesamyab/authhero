import { describe, it, expect, beforeEach } from "vitest";
import { getTestServer } from "./helpers/test-server";

describe("SCIM adapters", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];
  const tenantId = "test-tenant";
  const otherTenant = "other-tenant";
  const connectionId = "con_123";

  beforeEach(async () => {
    const server = await getTestServer();
    data = server.data;
  });

  describe("scimConfigurations", () => {
    it("creates, gets, updates and removes", async () => {
      const created = await data.scimConfigurations!.create(tenantId, {
        connection_id: connectionId,
        user_id_attribute: "externalId",
        mapping: [{ scim: "userName", auth0: "email" }],
      });
      expect(created.mapping).toEqual([{ scim: "userName", auth0: "email" }]);

      const fetched = await data.scimConfigurations!.get(
        tenantId,
        connectionId,
      );
      expect(fetched!.mapping).toEqual([{ scim: "userName", auth0: "email" }]);

      expect(
        await data.scimConfigurations!.get(otherTenant, connectionId),
      ).toBeNull();

      expect(
        await data.scimConfigurations!.update(tenantId, connectionId, {
          user_id_attribute: "userName",
          mapping: [{ scim: "name.givenName", auth0: "given_name" }],
        }),
      ).toBe(true);
      const updated = await data.scimConfigurations!.get(
        tenantId,
        connectionId,
      );
      expect(updated!.user_id_attribute).toBe("userName");
      expect(updated!.mapping).toEqual([
        { scim: "name.givenName", auth0: "given_name" },
      ]);

      expect(
        await data.scimConfigurations!.update(tenantId, "nope", {
          mapping: [],
        }),
      ).toBe(false);

      expect(
        await data.scimConfigurations!.remove(tenantId, connectionId),
      ).toBe(true);
      expect(
        await data.scimConfigurations!.get(tenantId, connectionId),
      ).toBeNull();
    });
  });

  describe("scimTokens", () => {
    it("creates, resolves by id/hash, lists, marks used, removes", async () => {
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_1",
        connection_id: connectionId,
        token_hash: "hash_abc",
        scopes: ["read:users"],
      });
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_2",
        connection_id: connectionId,
        token_hash: "hash_def",
        scopes: [],
      });
      await data.scimTokens!.create(tenantId, {
        token_id: "tok_3",
        connection_id: "con_other",
        token_hash: "hash_ghi",
        scopes: [],
      });

      expect((await data.scimTokens!.get(tenantId, "tok_1"))!.scopes).toEqual([
        "read:users",
      ]);
      expect(
        (await data.scimTokens!.getByHash(tenantId, "hash_abc"))!.token_id,
      ).toBe("tok_1");
      expect(
        await data.scimTokens!.getByHash(otherTenant, "hash_abc"),
      ).toBeNull();

      const list = await data.scimTokens!.listByConnection(
        tenantId,
        connectionId,
      );
      expect(list.map((t) => t.token_id).sort()).toEqual(["tok_1", "tok_2"]);

      const usedAt = new Date().toISOString();
      expect(await data.scimTokens!.markUsed(tenantId, "tok_1", usedAt)).toBe(
        true,
      );
      expect(
        (await data.scimTokens!.get(tenantId, "tok_1"))!.last_used_at,
      ).toBe(usedAt);

      expect(await data.scimTokens!.remove(tenantId, "tok_1")).toBe(true);
      expect(await data.scimTokens!.get(tenantId, "tok_1")).toBeNull();
    });
  });

  describe("scimExternalIds", () => {
    it("creates, looks up both ways, scopes by connection, removes", async () => {
      await data.scimExternalIds!.create(tenantId, {
        connection_id: connectionId,
        external_id: "ext-1",
        user_id: "auth0|1",
      });

      expect(
        (await data.scimExternalIds!.getByExternalId(
          tenantId,
          connectionId,
          "ext-1",
        ))!.user_id,
      ).toBe("auth0|1");
      expect(
        (await data.scimExternalIds!.getByUserId(
          tenantId,
          connectionId,
          "auth0|1",
        ))!.external_id,
      ).toBe("ext-1");
      expect(
        await data.scimExternalIds!.getByExternalId(
          tenantId,
          "con_other",
          "ext-1",
        ),
      ).toBeNull();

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
