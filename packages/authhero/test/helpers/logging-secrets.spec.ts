import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { AuditEventInsert, LogTypes } from "@authhero/adapter-interfaces";
import { logMessage } from "../../src/helpers/logging";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "./test-server";

async function auditEventFor(state: Record<string, unknown>) {
  const { env } = await getTestServer({ outbox: true });
  const events: AuditEventInsert[] = [];
  const outbox = env.data.outbox!;
  const create = outbox.create.bind(outbox);
  outbox.create = async (tenantId, event) => {
    events.push(event);
    return create(tenantId, event);
  };

  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.post("/", async (ctx) => {
    await logMessage(ctx, "tenantId", {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update entity",
      targetType: "entity",
      targetId: "entity-id",
      afterState: state,
    });
    return ctx.text("OK");
  });

  const response = await app.request("/", { method: "POST" }, env);
  expect(response.status).toBe(200);
  const event = events.find((e) => e.target.type === "entity");
  expect(event).toBeDefined();
  return event;
}

describe("logMessage secrets redaction", () => {
  it("replaces a secrets map in entity state", async () => {
    const event = await auditEventFor({
      code: "v1",
      secrets: { API_KEY: "secret-map-value" },
    });

    expect(event?.target.after?.secrets).toBe("[REDACTED]");
    expect(event?.target.after?.code).toBe("v1");
    expect(JSON.stringify(event)).not.toContain("secret-map-value");
  });

  it("keeps only the names of a secrets list", async () => {
    const event = await auditEventFor({
      secrets: [{ name: "API_KEY", value: "secret-list-value" }],
    });

    expect(event?.target.after?.secrets).toEqual([{ name: "API_KEY" }]);
    expect(JSON.stringify(event)).not.toContain("secret-list-value");
  });
});
