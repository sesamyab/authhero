// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DOMAINS_STORAGE_KEY,
  SELECTED_DOMAIN_STORAGE_KEY,
  type DomainConfig,
} from "./utils/domainUtils";

// The client reaches for browser auth state; stub the token helpers and the
// Auth0 SDK so only the response handling is exercised.
vi.mock("./utils/tokenUtils", () => ({
  default: vi.fn(async () => "test-token"),
  clearOrganizationTokenCache: vi.fn(),
  recoverFromTokenError: vi.fn(),
  getOrganizationToken: vi.fn(async () => "org-token"),
  getOrgAccessToken: vi.fn(async () => "org-token"),
}));

vi.mock("@auth0/auth0-spa-js", () => ({
  Auth0Client: vi.fn(function () {
    return {
      loginWithRedirect: vi.fn(),
      handleRedirectCallback: vi.fn(),
      getTokenSilently: vi.fn(),
      isAuthenticated: vi.fn(),
      logout: vi.fn(),
    };
  }),
}));

import {
  authorizedHttpClient,
  createOrganizationHttpClient,
} from "./authProvider";

const DOMAIN = "auth.example.com";

/**
 * Stores one signed-in domain and selects it, the way the domain selector
 * does, so `authorizedHttpClient` finds a config for the request.
 */
function useDomain(config: Partial<DomainConfig>) {
  const entry: DomainConfig = {
    url: DOMAIN,
    clientId: "default",
    connectionMethod: "login",
    ...config,
  };
  localStorage.setItem(DOMAINS_STORAGE_KEY, JSON.stringify([entry]));
  localStorage.setItem(SELECTED_DOMAIN_STORAGE_KEY, DOMAIN);
}

/** Makes every `fetch` answer with the given status and body text. */
function answerWith(status: number, body: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(body, { status, statusText: `status ${status}` }),
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  window.__AUTHHERO_ADMIN_CONFIG__ = { domain: "", clientId: "", apiUrl: "" };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("authorizedHttpClient errors", () => {
  // Each way of signing in has its own response handling, so both are checked.
  it.each([
    ["a stored token", { connectionMethod: "token", token: "t" } as const],
    ["a login", { connectionMethod: "login" } as const],
  ])("keeps the HTTP status of a refused call (%s)", async (_label, config) => {
    useDomain(config);

    for (const status of [403, 404, 405]) {
      answerWith(status, '{"message":"no"}');
      const failure = await authorizedHttpClient(
        `https://${DOMAIN}/api/v2/tenants/acme?status=${status}`,
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as { httpStatus?: number }).httpStatus).toBe(status);
    }
  });

  it.each([
    ["a stored token", { connectionMethod: "token", token: "t" } as const],
    ["a login", { connectionMethod: "login" } as const],
  ])(
    "uses the JSON body's message, not the raw body (%s)",
    async (_label, config) => {
      useDomain(config);
      answerWith(
        400,
        JSON.stringify({
          statusCode: 400,
          error: "Bad Request",
          message: "A client can have only one database connection enabled.",
          errorCode: "multiple_database_connections",
        }),
      );

      const failure = await authorizedHttpClient(
        `https://${DOMAIN}/api/v2/clients/app/connections`,
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect(failure).toHaveProperty(
        "message",
        "A client can have only one database connection enabled.",
      );
    },
  );

  it("falls back to the status text for a body that isn't JSON", async () => {
    useDomain({ connectionMethod: "token", token: "t" });
    answerWith(502, "<html>Bad gateway</html>");

    const failure = await authorizedHttpClient(
      `https://${DOMAIN}/api/v2/clients`,
    ).catch((error: unknown) => error);

    expect(failure).toHaveProperty("message", "status 502");
  });

  it("does not set `status`, so react-admin does not sign the user out on a 403", async () => {
    useDomain({ connectionMethod: "login" });
    answerWith(403, '{"message":"no"}');

    const failure = await authorizedHttpClient(
      `https://${DOMAIN}/api/v2/tenants/acme`,
    ).catch((error: unknown) => error);

    // `checkError` signs out on `status` 401 or 403.
    expect(failure).not.toHaveProperty("status");
  });

  it("still returns the parsed body on success", async () => {
    useDomain({ connectionMethod: "login" });
    answerWith(200, '{"ok":true}');

    const res = await authorizedHttpClient(
      `https://${DOMAIN}/api/v2/tenants/acme/ok`,
    );

    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
  });
});

describe("authorizedHttpClient headers", () => {
  it.each([
    ["a stored token", { connectionMethod: "token", token: "t" } as const],
    ["a login", { connectionMethod: "login" } as const],
  ])("sends a PUT body as JSON (%s)", async (_label, config) => {
    useDomain(config);
    answerWith(200, "{}");

    await authorizedHttpClient(
      `https://${DOMAIN}/api/v2/branding/templates/universal-login`,
      {
        method: "PUT",
        headers: new Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ body: "{% auth0:widget %}" }),
      },
    );

    const [, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(new Headers(init?.headers).get("content-type")).toBe(
      "application/json",
    );
  });
});

describe("authorizedHttpClient request dedupe", () => {
  it("does not hand an aborted request's promise to a replacement with the same body", async () => {
    useDomain({ connectionMethod: "token", token: "t" });
    answerWith(200, '{"ok":true}');
    const url = `https://${DOMAIN}/api/v2/branding/preview`;
    const body = JSON.stringify({ screen: "login" });

    const first = new AbortController();
    const firstCall = authorizedHttpClient(url, {
      method: "POST",
      body,
      signal: first.signal,
    }).catch((error: unknown) => error);
    first.abort();

    const second = await authorizedHttpClient(url, {
      method: "POST",
      body,
      signal: new AbortController().signal,
    });
    await firstCall;

    expect(second.status).toBe(200);
    // Two separate requests went out; the second did not reuse the first.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });
});

describe("createOrganizationHttpClient errors", () => {
  it.each([
    ["a stored token", { connectionMethod: "token", token: "t" } as const],
    ["a login", { connectionMethod: "login" } as const],
  ])("keeps the HTTP status of a refused call (%s)", async (_label, config) => {
    useDomain(config);
    const client = createOrganizationHttpClient("acme");

    for (const status of [403, 404, 405]) {
      answerWith(status, '{"message":"no"}');
      const failure = await client(
        `https://${DOMAIN}/api/v2/branding?status=${status}`,
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect(failure).toHaveProperty("message", "no");
      expect(failure).toHaveProperty("httpStatus", status);
      // `status` would make react-admin sign the user out on a 403.
      expect(failure).not.toHaveProperty("status");
    }
  });
});
