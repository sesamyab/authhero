import { describe, expect, it, afterEach, vi } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { queryWithPagination } from "../src/utils";
import { getTestServer, teardownTestServer } from "./helpers/test-server";

describe("tenants", () => {
  afterEach(async () => {
    await teardownTestServer();
  });

  it("persists flags passed on create", async () => {
    const { data } = await getTestServer();

    await data.tenants.create({
      id: "flagged",
      friendly_name: "Flagged",
      flags: { restrict_undefined_scopes: true, enable_sso: true },
    });

    const fetched = await data.tenants.get("flagged");
    expect(fetched?.flags).toEqual({
      restrict_undefined_scopes: true,
      enable_sso: true,
    });
  });

  it("should support crud operations", async () => {
    const { data } = await getTestServer();

    // ----------------------------------------
    // Create
    // ----------------------------------------
    const created = await data.tenants.create({
      id: "test-tenant",
      friendly_name: "Test Tenant",
      audience: "https://api.example.com",
      sender_email: "noreply@example.com",
      sender_name: "Test",
    });

    expect(created.id).toBe("test-tenant");
    expect(created.friendly_name).toBe("Test Tenant");
    expect(created.created_at).toBeDefined();
    expect(created.updated_at).toBeDefined();

    // ----------------------------------------
    // Get
    // ----------------------------------------
    const fetched = await data.tenants.get("test-tenant");
    expect(fetched).not.toBeNull();
    expect(fetched?.id).toBe("test-tenant");
    expect(fetched?.friendly_name).toBe("Test Tenant");

    // ----------------------------------------
    // Update
    // ----------------------------------------
    await data.tenants.update("test-tenant", {
      friendly_name: "Updated Tenant Name",
    });

    // Verify update
    const fetchedAfterUpdate = await data.tenants.get("test-tenant");
    expect(fetchedAfterUpdate?.friendly_name).toBe("Updated Tenant Name");

    // ----------------------------------------
    // List
    // ----------------------------------------
    const list = await data.tenants.list();
    expect(list.tenants.length).toBeGreaterThanOrEqual(1);
    expect(list.tenants.some((t) => t.id === "test-tenant")).toBe(true);

    // ----------------------------------------
    // Delete
    // ----------------------------------------
    const deleted = await data.tenants.remove("test-tenant");
    expect(deleted).toBe(true);

    // Verify deletion
    const fetchedAfterDelete = await data.tenants.get("test-tenant");
    expect(fetchedAfterDelete).toBeNull();
  });

  it("should match q against id and friendly_name", async () => {
    const { data } = await getTestServer();
    const base = {
      audience: "https://api.example.com",
      sender_email: "noreply@example.com",
      sender_name: "Test",
    };
    await data.tenants.create({
      ...base,
      id: "acme-prod",
      friendly_name: "Acme",
    });
    await data.tenants.create({ ...base, id: "other", friendly_name: "Other" });

    for (const q of ["acme-prod", "prod", "Acme"]) {
      const res = await data.tenants.list({ q });
      expect(res.tenants.map((t) => t.id)).toEqual(["acme-prod"]);
    }
  });

  it("should return null for non-existent tenant", async () => {
    const { data } = await getTestServer();

    const result = await data.tenants.get("non-existent-tenant");
    expect(result).toBeNull();
  });

  it("should handle multiple tenants", async () => {
    const { data } = await getTestServer();

    await data.tenants.create({
      id: "tenant-1",
      friendly_name: "Tenant 1",
      audience: "https://api1.example.com",
      sender_email: "noreply@tenant1.com",
      sender_name: "Tenant 1",
    });

    await data.tenants.create({
      id: "tenant-2",
      friendly_name: "Tenant 2",
      audience: "https://api2.example.com",
      sender_email: "noreply@tenant2.com",
      sender_name: "Tenant 2",
    });

    const list = await data.tenants.list();
    expect(list.tenants.length).toBe(2);
  });
  it("lists the children of a tenant for a parent_tenant_id query", async () => {
    const { data } = await getTestServer();
    const create = (id: string, parent?: string) =>
      data.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: id,
        ...(parent ? { parent_tenant_id: parent } : {}),
      });
    await create("partner");
    await create("leaf", "partner");
    await create("other");
    await create("spaced parent");
    await create("spaced leaf", "spaced parent");

    const children = async (q: string) =>
      (await data.tenants.list({ q, include_totals: true })).tenants.map(
        (t) => t.id,
      );

    expect(await children("parent_tenant_id:partner")).toEqual(["leaf"]);
    expect(await children('parent_tenant_id:"spaced parent"')).toEqual([
      "spaced leaf",
    ]);
    expect(await children("parent_tenant_id:other")).toEqual([]);
    // Free-text search still matches the id and the name.
    expect(await children("partner")).toContain("partner");
  });

  it("compares positions in the order of the list, also outside ASCII", async () => {
    const { data } = await getTestServer();
    // U+FF21 comes before an emoji in UTF-8, and after it in UTF-16.
    const ids = ["x-a", "x-\uFF21", "x-😀", "\uFF21-x"];
    for (const id of ids) {
      await data.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: id,
      });
    }
    for (const search of ["", "x AND "]) {
      const list = async (range: string) =>
        (
          await data.tenants.list({
            q: `${search}id:${range}`,
            sort: { sort_by: "id", sort_order: "asc" },
          })
        ).tenants.map((t) => t.id);

      expect(await list('>"x-\uFF21"')).toEqual(["x-😀", "\uFF21-x"]);
      expect(await list('>"x-😀"')).toEqual(["\uFF21-x"]);
      expect(await list('<"x-😀"')).toEqual(["x-a", "x-\uFF21"]);
      expect(await list('<"\uFF21-x"')).toEqual(ids.slice(0, 3));
    }
  });

  it("reads on after a key above U+E000", async () => {
    // Not through dynalite: it checks the bounds in UTF-16 order and refuses
    // these, which DynamoDB, ordering by UTF-8 bytes, accepts.
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    const send = vi.spyOn(client, "send").mockImplementation(() => ({
      Items: [],
    }));
    await queryWithPagination(
      { client, tableName: "table" },
      "pk",
      { q: 'id:>"\uFF20"' },
      { skPrefix: "X#", cursorField: "id" },
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].input).toMatchObject({
      ExpressionAttributeValues: {
        ":low": "X#\uFF20",
        ":high": "X#\u{10FFFF}",
      },
    });
  });
});
