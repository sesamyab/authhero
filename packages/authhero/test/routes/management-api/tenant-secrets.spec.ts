import { beforeEach, describe, it, expect } from "vitest";
import { AuditEventInsert } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

const TOKEN = "clear-twilio-token";
const ROTATED = "rotated-twilio-token";
const MASK = "********";
const TWILIO = { sid: "AC123", auth_token: TOKEN, from: "+15550100" };

describe("tenant mfa.twilio.auth_token in the management API", () => {
  let server: Awaited<ReturnType<typeof getTestServer>>;
  let events: AuditEventInsert[];
  let authorization: string;

  beforeEach(async () => {
    server = await getTestServer({
      outbox: true,
      encryption: true,
      tenantUpgrade: async () => {},
    });
    await server.env.data.tenants.update("tenantId", {
      mfa: { policy: "always", twilio: TWILIO },
    });
    authorization = `Bearer ${await getAdminToken()}`;

    events = [];
    const outbox = server.env.data.outbox!;
    const create = outbox.create.bind(outbox);
    outbox.create = async (tenantId, event) => {
      events.push(event);
      return create(tenantId, event);
    };
  });

  function request(method: string, path: string, body?: unknown) {
    return server.app.request(
      `/api/v2${path}`,
      {
        method,
        headers: {
          authorization,
          "tenant-id": "tenantId",
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      server.env,
    );
  }

  const storedTwilio = async () =>
    (await server.env.data.tenants.get("tenantId"))?.mfa?.twilio;

  it("masks the token on GET /tenants/settings", async () => {
    const response = await request("GET", "/tenants/settings");

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text).mfa).toEqual({
      policy: "always",
      twilio: { ...TWILIO, auth_token: MASK },
    });
  });

  it("does not claim a token is set when none is", async () => {
    await server.env.data.tenants.update("tenantId", {
      mfa: { twilio: { sid: "AC123" } },
    });

    const response = await request("GET", "/tenants/settings");
    expect((await response.json()).mfa.twilio).toEqual({ sid: "AC123" });
  });

  it("masks a new token in the PATCH response and its audit event, and stores it", async () => {
    const response = await request("PATCH", "/tenants/settings", {
      mfa: { twilio: { auth_token: ROTATED } },
    });

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(ROTATED);
    expect(JSON.parse(text).mfa.twilio.auth_token).toBe(MASK);
    expect(await storedTwilio()).toEqual({ ...TWILIO, auth_token: ROTATED });

    const event = events.find((e) => e.target.type === "tenant");
    expect(event?.target.before?.mfa).toMatchObject({
      twilio: { sid: "AC123", auth_token: "[REDACTED]" },
    });
    expect(event?.target.after?.mfa).toMatchObject({
      twilio: { sid: "AC123", auth_token: "[REDACTED]" },
    });
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(ROTATED);
  });

  it("keeps the stored token when a whole record is saved back", async () => {
    const record = await (await request("GET", "/tenants/settings")).json();

    const response = await request("PATCH", "/tenants/settings", {
      ...record,
      friendly_name: "Renamed",
      mfa: { ...record.mfa, twilio: { ...record.mfa.twilio, from: "+1999" } },
    });

    expect(response.status).toBe(200);
    expect(await storedTwilio()).toEqual({ ...TWILIO, from: "+1999" });
  });

  it.each([
    ["missing", {}],
    ["blank", { auth_token: "" }],
    ["whitespace", { auth_token: " \n" }],
    ["masked", { auth_token: MASK }],
  ])("keeps the stored token when it is %s", async (_name, twilio) => {
    const response = await request("PATCH", "/tenants/settings", {
      mfa: { twilio: { ...twilio, from: "+1999" } },
    });

    expect(response.status).toBe(200);
    expect(await storedTwilio()).toEqual({ ...TWILIO, from: "+1999" });
  });

  it.each([
    ["missing", {}],
    ["blank", { auth_token: "" }],
    ["whitespace", { auth_token: " \n" }],
    ["masked", { auth_token: MASK }],
  ])(
    "keeps the stored token when the Guardian endpoint gets a %s one",
    async (_name, twilio) => {
      const response = await request(
        "PUT",
        "/guardian/factors/sms/providers/twilio",
        { ...twilio, from: "+1999" },
      );

      expect(response.status).toBe(200);
      expect((await response.json()).auth_token).toBe(MASK);
      expect(await storedTwilio()).toEqual({ ...TWILIO, from: "+1999" });
    },
  );

  it("never stores the mask when there is no token to keep", async () => {
    await server.env.data.tenants.update("tenantId", {
      mfa: { policy: "always" },
    });

    const response = await request("PATCH", "/tenants/settings", {
      mfa: { twilio: { sid: "AC9", auth_token: MASK } },
    });

    expect(response.status).toBe(200);
    expect(await storedTwilio()).toEqual({ sid: "AC9" });
  });

  it("masks the token in the redeploy response and its audit event", async () => {
    await server.env.data.tenants.update("tenantId", {
      deployment_type: "wfp",
    });

    const response = await request("POST", "/tenants/tenantId/redeploy");

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text).mfa.twilio.auth_token).toBe(MASK);
    expect(events.some((e) => e.target.type === "tenant")).toBe(true);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("keeps a connection's twilio_token out of audit events", async () => {
    const created = await request("POST", "/connections", {
      name: "sms",
      strategy: "sms",
      options: { twilio_sid: "AC123", twilio_token: TOKEN },
    });
    expect(created.status).toBe(201);
    const { id } = await created.json();

    const updated = await request("PATCH", `/connections/${id}`, {
      options: { twilio_sid: "AC123", twilio_token: ROTATED },
    });
    expect(updated.status).toBe(200);

    expect(events.filter((e) => e.target.type === "connection")).toHaveLength(
      2,
    );
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(ROTATED);
  });
});
