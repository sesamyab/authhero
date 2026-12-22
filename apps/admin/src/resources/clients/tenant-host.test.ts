// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISCOVERY_TIMEOUT_MS, findTenantHostUrl } from "./tenant-host";

const fetchMock = vi.fn<typeof fetch>();

/**
 * A discovery answer per origin. Anything else fails as `fetch` does for a
 * missing DNS record, and for an error response such as an unknown tenant's
 * 404, which carries no CORS header.
 */
function serveIssuers(issuers: Record<string, string>) {
  fetchMock.mockImplementation(async (input) => {
    const issuer = issuers[new URL(String(input)).origin];
    if (!issuer) throw new TypeError("Failed to fetch");
    return Response.json({ issuer });
  });
}

const requested = () => fetchMock.mock.calls.map(([input]) => String(input));

// Every test uses its own API base, so none sees another's cached answer.
let apiNumber = 0;
let api = "";

beforeEach(() => {
  api = `https://api-${++apiNumber}.example.com`;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("findTenantHostUrl", () => {
  it("prefixes the tenant to the issuer's host, not the API's", async () => {
    serveIssuers({
      [api]: "https://token.example.com/",
      "https://acme.token.example.com": "https://acme.token.example.com/",
    });

    expect(await findTenantHostUrl("acme", api)).toBe(
      "https://acme.token.example.com",
    );
    expect(requested()).toEqual([
      `${api}/.well-known/openid-configuration`,
      "https://acme.token.example.com/.well-known/openid-configuration",
    ]);
  });

  it("keeps the issuer's port", async () => {
    serveIssuers({
      [api]: "https://token.example.com:8443/",
      "https://acme.token.example.com:8443":
        "https://acme.token.example.com:8443/",
    });

    expect(await findTenantHostUrl("acme", api)).toBe(
      "https://acme.token.example.com:8443",
    );
  });

  it("never prefixes a tenant whose issuer already is its own host", async () => {
    // The API base is the WFP tenant's worker itself.
    const own = "https://acme.token.example.com";
    serveIssuers({ [api]: `${own}/`, [own]: `${own}/` });

    expect(await findTenantHostUrl("acme", api)).toBe(own);
    expect(requested().join()).not.toContain("acme.acme");
  });

  it("gives up when the tenant host doesn't resolve", async () => {
    serveIssuers({ [api]: "https://token.example.com/" });

    expect(await findTenantHostUrl("acme", api)).toBeNull();
  });

  it("gives up when the host answers with an issuer on another host", async () => {
    serveIssuers({
      [api]: "https://token.example.com/",
      "https://acme.token.example.com": "https://token.example.com/",
    });

    expect(await findTenantHostUrl("acme", api)).toBeNull();
  });

  it.each([
    ["an error status", () => new Response("nope", { status: 404 })],
    ["a body that isn't JSON", () => new Response("<html></html>")],
    ["no issuer", () => Response.json({})],
    ["an issuer that isn't a URL", () => Response.json({ issuer: "acme" })],
  ])("gives up on %s from the tenant host", async (_, answer) => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ issuer: "https://token.example.com/" }),
      )
      .mockResolvedValueOnce(answer());

    expect(await findTenantHostUrl("acme", api)).toBeNull();
  });

  it("gives up when the API base has no discovery", async () => {
    serveIssuers({});

    expect(await findTenantHostUrl("acme", api)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    "http://localhost:3000/",
    "https://127.0.0.1:3000/",
    "https://10.0.0.5/",
    "https://[::1]:3000/",
  ])("derives no host from the issuer %s", async (issuer) => {
    serveIssuers({ [api]: issuer });

    expect(await findTenantHostUrl("acme", api)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["Acme", "acme.eu", "acme_eu", "-acme"])(
    "derives no host for the tenant id %s",
    async (tenantId) => {
      serveIssuers({ [api]: "https://token.example.com/" });

      expect(await findTenantHostUrl(tenantId, api)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("asks nothing without an API base", async () => {
    expect(await findTenantHostUrl("acme", "")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("times out a host that never answers", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ issuer: "https://token.example.com/" }),
      )
      .mockImplementationOnce(
        (_, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      );
    const result = findTenantHostUrl("acme", api);

    await vi.advanceTimersByTimeAsync(DISCOVERY_TIMEOUT_MS);

    expect(await result).toBeNull();
  });

  it("caches the answer per tenant and API base, for a while", async () => {
    vi.useFakeTimers();
    serveIssuers({ [api]: "https://token.example.com/" });

    await findTenantHostUrl("acme", api);
    await findTenantHostUrl("acme", api);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await findTenantHostUrl("other", api);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await findTenantHostUrl("acme", `${api}/other`);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
    await findTenantHostUrl("acme", api);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });
});
