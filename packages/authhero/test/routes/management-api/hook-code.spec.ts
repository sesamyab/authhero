import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { CodeExecutor } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";
import { seedTenant } from "../../helpers/seed-tenant";

type HookCodeBody = {
  id: string;
  tenant_id: string;
  code: string;
  secrets?: Array<{ name: string; value?: string }>;
  created_at: string;
  updated_at: string;
  deploymentStatus?: "deployed" | "failed" | "not_required";
  deploymentError?: string;
};

function makeRecordingExecutor(options: { failDeploy?: boolean } = {}) {
  const deployCalls: Array<{ id: string; code: string }> = [];
  const removeCalls: string[] = [];
  const executor: CodeExecutor = {
    execute: async () => ({
      success: true,
      durationMs: 1,
      apiCalls: [],
      logs: [],
    }),
    deploy: async (id, code) => {
      if (options.failDeploy) {
        throw new Error("deploy exploded");
      }
      deployCalls.push({ id, code });
    },
    remove: async (id) => {
      removeCalls.push(id);
    },
  };
  return { executor, deployCalls, removeCalls };
}

describe("management-api hook-code", () => {
  async function setup(args: Parameters<typeof getTestServer>[0] = {}) {
    const { managementApp, env } = await getTestServer(args);
    return {
      env,
      managementClient: testClient(managementApp, env),
      token: await getAdminToken(),
    };
  }

  describe("POST /api/v2/hook-code", () => {
    it("creates hook code and reports not_required without a code executor", async () => {
      const { env, managementClient, token } = await setup();

      const response = await managementClient["hook-code"].$post(
        {
          json: {
            code: "export default async function () {}",
            secrets: { API_KEY: "secret" },
          },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(201);
      const body = (await response.json()) as HookCodeBody;
      expect(body).toMatchObject({
        tenant_id: "tenantId",
        code: "export default async function () {}",
        secrets: [{ name: "API_KEY" }],
        deploymentStatus: "not_required",
      });
      expect(JSON.stringify(body)).not.toContain('"secret"');
      expect(body.id).toEqual(expect.any(String));
      expect(body.created_at).toEqual(expect.any(String));
      expect(body.updated_at).toEqual(expect.any(String));
      expect(body.deploymentError).toBeUndefined();

      const stored = await env.data.hookCode.get("tenantId", body.id);
      expect(stored?.code).toBe("export default async function () {}");
      expect(stored?.secrets).toEqual({ API_KEY: "secret" });
    });

    it("deploys through the code executor and reports deployed", async () => {
      const { executor, deployCalls } = makeRecordingExecutor();
      const { managementClient, token } = await setup({
        codeExecutor: executor,
      });

      const response = await managementClient["hook-code"].$post(
        {
          json: { code: "export default async function () {}" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(201);
      const body = (await response.json()) as HookCodeBody;
      expect(body.deploymentStatus).toBe("deployed");
      expect(deployCalls).toEqual([
        { id: body.id, code: "export default async function () {}" },
      ]);
    });

    it("still returns 201 with failed status when deployment throws", async () => {
      const { executor } = makeRecordingExecutor({ failDeploy: true });
      const { env, managementClient, token } = await setup({
        codeExecutor: executor,
      });

      const response = await managementClient["hook-code"].$post(
        {
          json: { code: "export default async function () {}" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(201);
      const body = (await response.json()) as HookCodeBody;
      expect(body.deploymentStatus).toBe("failed");
      expect(body.deploymentError).toBe("deploy exploded");
      // The row is persisted even though the deployment failed.
      expect(await env.data.hookCode.get("tenantId", body.id)).not.toBeNull();
    });

    it("rejects a body without code", async () => {
      const { managementClient, token } = await setup();

      const response = await managementClient["hook-code"].$post(
        {
          // @ts-expect-error - deliberately missing the required code field
          json: { secrets: {} },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(400);
    });
  });

  describe("GET /api/v2/hook-code/{id}", () => {
    it("returns the stored hook code", async () => {
      const { env, managementClient, token } = await setup();
      const created = await env.data.hookCode.create("tenantId", {
        code: "export default async function () {}",
        secrets: { TOKEN: "abc" },
      });

      const response = await managementClient["hook-code"][":id"].$get(
        {
          param: { id: created.id },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as HookCodeBody;
      expect(body).toMatchObject({
        id: created.id,
        tenant_id: "tenantId",
        code: "export default async function () {}",
        secrets: [{ name: "TOKEN" }],
      });
      expect(JSON.stringify(body)).not.toContain("abc");
    });

    it("returns 404 for an unknown id", async () => {
      const { managementClient, token } = await setup();

      const response = await managementClient["hook-code"][":id"].$get(
        {
          param: { id: "does-not-exist" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
    });

    it("returns 404 when the hook code belongs to another tenant", async () => {
      const { env, managementClient, token } = await setup();
      await seedTenant(env.data, "otherTenant");
      const created = await env.data.hookCode.create("otherTenant", {
        code: "export default async function () {}",
      });

      const response = await managementClient["hook-code"][":id"].$get(
        {
          param: { id: created.id },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
    });
  });

  describe("PUT /api/v2/hook-code/{id}", () => {
    it("replaces the code and redeploys", async () => {
      const { executor, deployCalls } = makeRecordingExecutor();
      const { env, managementClient, token } = await setup({
        codeExecutor: executor,
      });
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { A: "1" },
      });

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2", secrets: { A: "2" } },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as HookCodeBody;
      expect(body).toMatchObject({
        id: created.id,
        code: "v2",
        secrets: [{ name: "A" }],
        deploymentStatus: "deployed",
      });
      expect(deployCalls).toEqual([{ id: created.id, code: "v2" }]);

      const stored = await env.data.hookCode.get("tenantId", created.id);
      expect(stored?.code).toBe("v2");
      expect(stored?.secrets).toEqual({ A: "2" });
    });

    it("keeps a named secret sent without a value and removes the ones left out", async () => {
      const { env, managementClient, token } = await setup();
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { KEEP: "kept-value", DROP: "dropped-value" },
      });

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: {
            code: "v2",
            secrets: [{ name: "KEEP" }, { name: "NEW", value: "new-value" }],
          },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as HookCodeBody;
      expect(body.secrets).toEqual([{ name: "KEEP" }, { name: "NEW" }]);
      expect(JSON.stringify(body)).not.toContain("-value");

      const stored = await env.data.hookCode.get("tenantId", created.id);
      expect(stored?.secrets).toEqual({
        KEEP: "kept-value",
        NEW: "new-value",
      });
    });

    it("keeps every stored secret when the write leaves secrets out", async () => {
      const { env, managementClient, token } = await setup();
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { A: "1", B: "2" },
      });

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      const stored = await env.data.hookCode.get("tenantId", created.id);
      expect(stored?.secrets).toEqual({ A: "1", B: "2" });
    });

    it("returns 400 for a named secret without a value and nothing stored", async () => {
      const { env, managementClient, token } = await setup();
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { A: "1" },
      });

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2", secrets: [{ name: "UNKNOWN" }] },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(400);
      const stored = await env.data.hookCode.get("tenantId", created.id);
      expect(stored?.code).toBe("v1");
      expect(stored?.secrets).toEqual({ A: "1" });
    });

    it("does not resolve a secret name to an inherited property", async () => {
      const { env, managementClient, token } = await setup();
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { A: "1" },
      });

      for (const name of ["toString", "constructor", "__proto__"]) {
        const response = await managementClient["hook-code"][":id"].$put(
          {
            param: { id: created.id },
            json: { code: "v2", secrets: [{ name }] },
            header: { "tenant-id": "tenantId" },
          },
          { headers: { authorization: `Bearer ${token}` } },
        );
        expect(response.status).toBe(400);
      }

      const reserved = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2", secrets: [{ name: "__proto__", value: "x" }] },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(reserved.status).toBe(400);

      const stored = await env.data.hookCode.get("tenantId", created.id);
      expect(stored?.code).toBe("v1");
      expect(stored?.secrets).toEqual({ A: "1" });
    });

    it("leaves secret values out of the audit events", async () => {
      const { env, managementClient, token } = await setup({ outbox: true });
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
        secrets: { A: "stored-secret-value" },
      });
      const events: unknown[] = [];
      const outbox = env.data.outbox!;
      const originalCreate = outbox.create.bind(outbox);
      outbox.create = async (tenantId, event) => {
        events.push(event);
        return originalCreate(tenantId, event);
      };

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2", secrets: { A: "sent-secret-value" } },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      expect(events.length).toBeGreaterThan(0);
      expect(JSON.stringify(events)).not.toContain("secret-value");
    });

    it("returns 404 for an unknown id", async () => {
      const { managementClient, token } = await setup();

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: "does-not-exist" },
          json: { code: "v2" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
    });

    it("returns 404 and leaves another tenant's hook code untouched", async () => {
      const { env, managementClient, token } = await setup();
      await seedTenant(env.data, "otherTenant");
      const created = await env.data.hookCode.create("otherTenant", {
        code: "v1",
      });

      const response = await managementClient["hook-code"][":id"].$put(
        {
          param: { id: created.id },
          json: { code: "v2" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
      const stored = await env.data.hookCode.get("otherTenant", created.id);
      expect(stored?.code).toBe("v1");
    });
  });

  describe("DELETE /api/v2/hook-code/{id}", () => {
    it("removes the hook code and the deployed worker", async () => {
      const { executor, removeCalls } = makeRecordingExecutor();
      const { env, managementClient, token } = await setup({
        codeExecutor: executor,
      });
      const created = await env.data.hookCode.create("tenantId", {
        code: "v1",
      });

      const response = await managementClient["hook-code"][":id"].$delete(
        {
          param: { id: created.id },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(200);
      expect(await env.data.hookCode.get("tenantId", created.id)).toBeNull();
      expect(removeCalls).toEqual([created.id]);
    });

    it("returns 404 for an unknown id", async () => {
      const { managementClient, token } = await setup();

      const response = await managementClient["hook-code"][":id"].$delete(
        {
          param: { id: "does-not-exist" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
    });

    it("returns 404 and keeps another tenant's hook code", async () => {
      const { executor, removeCalls } = makeRecordingExecutor();
      const { env, managementClient, token } = await setup({
        codeExecutor: executor,
      });
      await seedTenant(env.data, "otherTenant");
      const created = await env.data.hookCode.create("otherTenant", {
        code: "v1",
      });

      const response = await managementClient["hook-code"][":id"].$delete(
        {
          param: { id: created.id },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );

      expect(response.status).toBe(404);
      expect(
        await env.data.hookCode.get("otherTenant", created.id),
      ).not.toBeNull();
      expect(removeCalls).toEqual([]);
    });
  });
});
