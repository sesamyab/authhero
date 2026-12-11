import { describe, it, expect } from "vitest";
import { ProxyRoute } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

type ListBody = { proxy_routes: ProxyRoute[] };

const PASSWORD = "a-long-basic-auth-password";
const API_KEY = "upstream-api-key-0123456789";

describe("management-api proxy-routes write-only handler fields", () => {
  async function setup() {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const proxyRoutes = env.data.proxyRoutes;
    if (!proxyRoutes) {
      throw new Error("test adapter does not expose proxyRoutes");
    }

    const request = (
      path: string,
      init: { method?: string; body?: unknown } = {},
    ) =>
      managementApp.request(
        `/proxy-routes${path}`,
        {
          method: init.method ?? "GET",
          headers: {
            "tenant-id": "tenantId",
            authorization: `Bearer ${token}`,
            ...(init.body !== undefined
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(init.body !== undefined
            ? { body: JSON.stringify(init.body) }
            : {}),
        },
        env,
      );

    const create = async () => {
      const response = await request("", {
        method: "POST",
        body: {
          custom_domain_id: "cd_1",
          match: { path: "/*" },
          handlers: [
            {
              type: "basic_auth",
              options: { username: "admin", password: PASSWORD },
            },
            {
              type: "headers",
              options: {
                request: { "X-Api-Key": API_KEY, "X-Env": "prod" },
                response: { "X-Frame-Options": "DENY" },
              },
            },
            {
              type: "http",
              options: { upstream_url: "https://origin.example.com" },
            },
          ],
        },
      });
      expect(response.status).toBe(201);
      return (await response.json()) as ProxyRoute;
    };

    const stored = async (id: string) => {
      const route = await proxyRoutes.get("tenantId", id);
      if (!route) throw new Error("route not stored");
      return route;
    };

    return { request, create, stored };
  }

  it("returns hints instead of the password and the request header values", async () => {
    const { request, create, stored } = await setup();
    const created = await create();

    const expectRedacted = (route: ProxyRoute) => {
      expect(route.handlers[0]?.options).toEqual({
        username: "admin",
        password_hint: "a-lo••••••••",
      });
      expect(route.handlers[1]?.options).toEqual({
        request_hint: { "X-Api-Key": "upst••••••••", "X-Env": "••••••••" },
        response: { "X-Frame-Options": "DENY" },
      });
      expect(JSON.stringify(route)).not.toContain(PASSWORD);
      expect(JSON.stringify(route)).not.toContain(API_KEY);
    };

    expectRedacted(created);
    expectRedacted(
      (await (await request(`/${created.id}`)).json()) as ProxyRoute,
    );
    const list = (await (await request("")).json()) as ListBody;
    expectRedacted(list.proxy_routes[0]!);

    const route = await stored(created.id);
    expect(route.handlers[0]?.options.password).toBe(PASSWORD);
    expect(route.handlers[1]?.options.request).toEqual({
      "X-Api-Key": API_KEY,
      "X-Env": "prod",
    });
  });

  it("keeps the stored values when a GET response is sent back", async () => {
    const { request, create, stored } = await setup();
    const created = await create();
    const fetched = (await (
      await request(`/${created.id}`)
    ).json()) as ProxyRoute;

    const response = await request(`/${created.id}`, {
      method: "PATCH",
      body: { match: { path: "/app/*" }, handlers: fetched.handlers },
    });
    expect(response.status).toBe(200);

    const route = await stored(created.id);
    expect(route.match.path).toBe("/app/*");
    expect(route.handlers[0]?.options).toEqual({
      username: "admin",
      password: PASSWORD,
    });
    expect(route.handlers[1]?.options).toEqual({
      request: { "X-Api-Key": API_KEY, "X-Env": "prod" },
      response: { "X-Frame-Options": "DENY" },
    });
  });

  it("keeps blank values, replaces sent values and drops headers left out of a sent map", async () => {
    const { request, create, stored } = await setup();
    const created = await create();

    const response = await request(`/${created.id}`, {
      method: "PATCH",
      body: {
        handlers: [
          { type: "basic_auth", options: { username: "root", password: "" } },
          {
            type: "headers",
            options: { request: { "X-Api-Key": "", "X-Trace": "on" } },
          },
          {
            type: "http",
            options: { upstream_url: "https://origin.example.com" },
          },
        ],
      },
    });
    expect(response.status).toBe(200);

    const route = await stored(created.id);
    expect(route.handlers[0]?.options).toEqual({
      username: "root",
      password: PASSWORD,
    });
    expect(route.handlers[1]?.options.request).toEqual({
      "X-Api-Key": API_KEY,
      "X-Trace": "on",
    });

    const replaced = await request(`/${created.id}`, {
      method: "PATCH",
      body: {
        handlers: [
          {
            type: "basic_auth",
            options: { username: "root", password: "new-password" },
          },
          { type: "headers", options: { request: {} } },
          {
            type: "http",
            options: { upstream_url: "https://origin.example.com" },
          },
        ],
      },
    });
    expect(replaced.status).toBe(200);
    const after = await stored(created.id);
    expect(after.handlers[0]?.options.password).toBe("new-password");
    expect(after.handlers[1]?.options.request).toEqual({});
  });

  it("requires kept request header values again when the upstream changes", async () => {
    const { request, create, stored } = await setup();
    const created = await create();
    const fetched = (await (
      await request(`/${created.id}`)
    ).json()) as ProxyRoute;

    const moved = fetched.handlers.map((handler) =>
      handler.type === "http"
        ? { type: "http", options: { upstream_url: "https://other.example" } }
        : handler,
    );

    const rejected = await request(`/${created.id}`, {
      method: "PATCH",
      body: { handlers: moved },
    });
    expect(rejected.status).toBe(400);
    const error = (await rejected.json()) as {
      message: string;
      errorCode: string;
    };
    expect(error.errorCode).toBe("invalid_body");
    expect(error.message).toBe(
      "handlers[1].options.request.X-Api-Key, handlers[1].options.request.X-Env must be provided when handlers[2].options.upstream_url changes",
    );
    expect((await stored(created.id)).handlers[2]?.options.upstream_url).toBe(
      "https://origin.example.com",
    );

    // Sending the values again is accepted. The basic auth password is
    // checked against incoming requests and never sent upstream, so it can
    // stay as it is.
    const accepted = await request(`/${created.id}`, {
      method: "PATCH",
      body: {
        handlers: moved.map((handler) =>
          handler.type === "headers"
            ? {
                type: "headers",
                options: {
                  request: { "X-Api-Key": API_KEY, "X-Env": "prod" },
                },
              }
            : handler,
        ),
      },
    });
    expect(accepted.status).toBe(200);
    const route = await stored(created.id);
    expect(route.handlers[0]?.options.password).toBe(PASSWORD);
    expect(route.handlers[2]?.options.upstream_url).toBe(
      "https://other.example",
    );
  });

  it("treats a new or replaced upstream handler as a change of destination", async () => {
    const { request, create } = await setup();
    const created = await create();

    const response = await request(`/${created.id}`, {
      method: "PATCH",
      body: {
        handlers: [
          { type: "headers", options: {} },
          { type: "service_binding", options: { binding: "OTHER" } },
        ],
      },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toMatch(
      /must be provided when handlers\[1\]\.type changes$/,
    );
  });

  it("allows middleware changes while request header values are kept", async () => {
    const { request, create, stored } = await setup();
    const created = await create();

    const response = await request(`/${created.id}`, {
      method: "PATCH",
      body: {
        handlers: [
          { type: "cors", options: { origins: ["https://app.example"] } },
          { type: "headers", options: {} },
          {
            type: "http",
            options: { upstream_url: "https://origin.example.com" },
          },
        ],
      },
    });
    expect(response.status).toBe(200);
    expect((await stored(created.id)).handlers[1]?.options.request).toEqual({
      "X-Api-Key": API_KEY,
      "X-Env": "prod",
    });
  });

  describe("several handlers of the same type", () => {
    const KEY_A = "aaaa-first-upstream-key-0123";
    const KEY_B = "bbbb-second-upstream-key-0123";

    async function createTwoHeaders(
      request: Awaited<ReturnType<typeof setup>>["request"],
    ) {
      const response = await request("", {
        method: "POST",
        body: {
          custom_domain_id: "cd_1",
          match: { path: "/*" },
          handlers: [
            { type: "headers", options: { request: { "X-Api-Key": KEY_A } } },
            { type: "headers", options: { request: { "X-Api-Key": KEY_B } } },
            {
              type: "http",
              options: { upstream_url: "https://origin.example.com" },
            },
          ],
        },
      });
      expect(response.status).toBe(201);
      const route: ProxyRoute = await response.json();
      return route;
    }

    it("requires kept values again when a handler of the type is removed", async () => {
      const { request, stored } = await setup();
      const route = await createTwoHeaders(request);

      const [, second, upstream] = route.handlers;
      const response = await request(`/${route.id}`, {
        method: "PATCH",
        body: { handlers: [second, upstream] },
      });
      expect(response.status).toBe(400);
      const error: { message: string } = await response.json();
      expect(error.message).toBe(
        "handlers[0].options.request must be provided when handlers changes",
      );
      expect(
        (await stored(route.id)).handlers.map((h) => h.options?.request),
      ).toEqual([{ "X-Api-Key": KEY_A }, { "X-Api-Key": KEY_B }, undefined]);
    });

    it("refuses hints that do not match the stored handler they pair with", async () => {
      const { request, stored } = await setup();
      const route = await createTwoHeaders(request);

      const [first, second, upstream] = route.handlers;
      const response = await request(`/${route.id}`, {
        method: "PATCH",
        body: { handlers: [second, first, upstream] },
      });
      expect(response.status).toBe(400);

      const viaValues = await request(`/${route.id}`, {
        method: "PATCH",
        body: {
          handlers: [
            {
              type: "headers",
              options: { request: second?.options?.request_hint },
            },
            {
              type: "headers",
              options: { request: first?.options?.request_hint },
            },
            upstream,
          ],
        },
      });
      expect(viaValues.status).toBe(400);
      expect(
        (await stored(route.id)).handlers.map((h) => h.options?.request),
      ).toEqual([{ "X-Api-Key": KEY_A }, { "X-Api-Key": KEY_B }, undefined]);
    });

    it("keeps the values when the handlers are sent back in their stored order", async () => {
      const { request, stored } = await setup();
      const route = await createTwoHeaders(request);

      const response = await request(`/${route.id}`, {
        method: "PATCH",
        body: { handlers: route.handlers },
      });
      expect(response.status).toBe(200);
      expect(
        (await stored(route.id)).handlers.map((h) => h.options?.request),
      ).toEqual([{ "X-Api-Key": KEY_A }, { "X-Api-Key": KEY_B }, undefined]);
    });
  });
});
