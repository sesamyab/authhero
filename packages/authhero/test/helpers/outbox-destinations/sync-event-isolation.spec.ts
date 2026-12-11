import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AuditEvent } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../token";
import { getTestServer } from "../test-server";
import { LogsDestination } from "../../../src/helpers/outbox-destinations/logs";
import { LogStreamDestination } from "../../../src/helpers/outbox-destinations/log-streams";
import { PipelineDestination } from "../../../src/helpers/outbox-destinations/pipeline";
import { WebhookDestination } from "../../../src/helpers/outbox-destinations/webhooks";
import { CodeHookDestination } from "../../../src/helpers/outbox-destinations/code-hooks";
import { RegistrationFinalizerDestination } from "../../../src/helpers/outbox-destinations/registration-finalizer";
import { ControlPlaneSyncDestination } from "../../../src/helpers/outbox-destinations/control-plane-sync";

const PASSWORD = "sync-only-basic-auth-password";
const API_KEY = "sync-only-upstream-api-key";

const route = {
  id: "pr_1",
  tenant_id: "tenantId",
  custom_domain_id: "cd_1",
  priority: 100,
  match: { path: "/*" },
  handlers: [
    { type: "basic_auth", options: { username: "admin", password: PASSWORD } },
    { type: "headers", options: { request: { "X-Api-Key": API_KEY } } },
    { type: "http", options: { upstream_url: "https://origin.example" } },
  ],
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function syncEvent(): AuditEvent {
  return {
    id: "evt_sync",
    tenant_id: "tenantId",
    event_type: "controlplane.sync.proxy_route.updated",
    log_type: "sapi",
    description: "Replicate proxy_route updated to control plane",
    category: "system",
    actor: { type: "system" },
    target: { type: "proxy_route", id: route.id, after: route },
    request: { method: "PATCH", path: "/api/v2/proxy-routes/pr_1", ip: "" },
    hostname: "",
    timestamp: new Date().toISOString(),
  };
}

/**
 * `controlplane.sync.*` outbox rows carry the full entity, including the
 * write-only values of a proxy route, because they replicate it to the
 * control plane. They must only ever be delivered to the control-plane sync
 * destination and never be returned by a management API read.
 */
describe("controlplane.sync events stay with the control-plane sync destination", () => {
  it("is accepted by the sync destination only", async () => {
    const { env } = await getTestServer();
    const getServiceToken = async () => "token";
    const destinations = [
      new LogsDestination(env.data.logs),
      new LogStreamDestination(env.data.logStreams),
      new PipelineDestination({
        endpoint: "https://stream.example.com",
        token: "token",
      }),
      new WebhookDestination(env.data.hooks, getServiceToken),
      new CodeHookDestination(env.data, undefined),
      new RegistrationFinalizerDestination(env.data.users),
    ];
    for (const destination of destinations) {
      expect(destination.accepts(syncEvent()), destination.name).toBe(false);
    }
    expect(
      new ControlPlaneSyncDestination({
        baseUrl: "https://control-plane.example.com",
        getServiceToken,
      }).accepts(syncEvent()),
    ).toBe(true);
  });

  it("covers every outbox destination", () => {
    // A new destination has to be added to the test above.
    const dir = fileURLToPath(
      new URL("../../../src/helpers/outbox-destinations/", import.meta.url),
    );
    expect(readdirSync(dir).sort()).toEqual([
      "code-hooks.ts",
      "control-plane-sync.ts",
      "index.ts",
      "log-streams.ts",
      "logs.ts",
      "pipeline.ts",
      "registration-finalizer.ts",
      "webhooks.ts",
    ]);
  });

  it("is never returned with its values by the management API", async () => {
    const { managementApp, env } = await getTestServer({ outbox: true });
    const token = await getAdminToken();
    const outbox = env.data.outbox;
    if (!outbox) throw new Error("test adapter has no outbox");

    const request = (
      path: string,
      init: { method?: string; body?: unknown } = {},
    ) =>
      managementApp.request(
        path,
        {
          method: init.method ?? "GET",
          headers: {
            "tenant-id": "tenantId",
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          ...(init.body !== undefined
            ? { body: JSON.stringify(init.body) }
            : {}),
        },
        env,
      );

    // A real write enqueues the replication event and runs the outbox.
    const created = await request("/proxy-routes", {
      method: "POST",
      body: {
        custom_domain_id: "cd_1",
        match: { path: "/*" },
        handlers: route.handlers,
      },
    });
    expect(created.status).toBe(201);

    // A replication event that could not be delivered is listed as failed.
    const id = await outbox.create("tenantId", syncEvent());
    await outbox.deadLetter(id, "control plane returned 503");

    const logs = await request("/logs?per_page=100");
    expect(logs.status).toBe(200);
    const failed = await request("/failed-events");
    expect(failed.status).toBe(200);

    for (const body of [await logs.text(), await failed.text()]) {
      expect(body).not.toContain(PASSWORD);
      expect(body).not.toContain(API_KEY);
    }
    expect(
      JSON.stringify(await (await request("/failed-events")).json()),
    ).toContain("password_hint");
  });
});
