/**
 * The Provisioning tab against the real data provider and HTTP client, with
 * only `fetch` and the token helpers stubbed. The errors it has to tell apart
 * are the ones the client really throws, not ones made up to match the check.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  CoreAdminContext,
  Form,
  RecordContextProvider,
  TestMemoryRouter,
} from "ra-core";
import { getDataproviderForTenant } from "@/dataProvider";
import {
  DOMAINS_STORAGE_KEY,
  SELECTED_DOMAIN_STORAGE_KEY,
  type DomainConfig,
} from "@/utils/domainUtils";
import { installDomPolyfills } from "@/test/helpers";
import { ProvisioningTab } from "./provisioning-tab";

vi.mock("@/utils/tokenUtils", () => ({
  default: vi.fn(async () => "test-token"),
  clearOrganizationTokenCache: vi.fn(),
  recoverFromTokenError: vi.fn(),
  getOrganizationToken: vi.fn(async () => "org-token"),
  getOrgAccessToken: vi.fn(async () => "org-token"),
}));

vi.mock("@auth0/auth0-spa-js", () => ({
  Auth0Client: vi.fn(function () {
    return { loginWithRedirect: vi.fn(), handleRedirectCallback: vi.fn() };
  }),
}));

const DOMAIN = "auth.example.com";

beforeAll(installDomPolyfills);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function signIn() {
  window.__AUTHHERO_ADMIN_CONFIG__ = { domain: "", clientId: "", apiUrl: "" };
  const domain: DomainConfig = {
    url: DOMAIN,
    clientId: "default",
    connectionMethod: "token",
    token: "t",
  };
  localStorage.setItem(DOMAINS_STORAGE_KEY, JSON.stringify([domain]));
  localStorage.setItem(SELECTED_DOMAIN_STORAGE_KEY, DOMAIN);
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** An error body as the management API's `managementError` writes it. */
const refusal = (status: number, error: string, message: string) =>
  json(status, { statusCode: status, error, message });

const notConfigured = () =>
  refusal(404, "Not Found", "Directory provisioning configuration not found");

function renderTab(answer: (method: string) => Response) {
  signIn();
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    answer(init?.method ?? "GET"),
  );
  vi.stubGlobal("fetch", fetch);
  render(
    <TestMemoryRouter>
      <CoreAdminContext dataProvider={getDataproviderForTenant("acme", DOMAIN)}>
        <RecordContextProvider
          value={{ id: "con_1", strategy: "google-apps", options: {} }}
        >
          <Form>
            <ProvisioningTab />
          </Form>
        </RecordContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return fetch;
}

describe("directory sync through the real data provider", () => {
  it("offers to enable directory sync on the API's 404, then enables it", async () => {
    let enabled = false;
    const configuration = {
      mapping: [{ auth0: "email", idp: "primaryEmail" }],
      synchronize_automatically: false,
      synchronize_groups: "off",
    };
    const fetch = renderTab((method) => {
      if (method === "POST") enabled = true;
      return enabled ? json(200, configuration) : notConfigured();
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Enable directory sync" }),
    );
    await screen.findByText("Last synchronization");
    expect(
      screen.queryByText("Directory provisioning configuration not found"),
    ).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      `https://${DOMAIN}/api/v2/connections/con_1/directory-provisioning`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("shows the server's message for any other refusal", async () => {
    renderTab(() => refusal(403, "Forbidden", "Insufficient scope"));

    expect(await screen.findByText("Insufficient scope")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Enable directory sync" }),
    ).toBeNull();
  });
});

describe("SCIM through the real data provider", () => {
  it("reads the API's 404 as SCIM being off", async () => {
    signIn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        refusal(404, "Not Found", "The SCIM configuration does not exist."),
      ),
    );

    await expect(
      getDataproviderForTenant("acme", DOMAIN).getScimConfiguration("con_1"),
    ).resolves.toBeNull();
  });
});

describe("other optional routes through the real data provider", () => {
  const provider = (status: number) => {
    signIn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => refusal(status, "Error", "no")),
    );
    return getDataproviderForTenant("acme", DOMAIN);
  };

  it("reads a missing route as nothing to show", async () => {
    await expect(
      provider(404).getTenantDeploymentOptions(),
    ).resolves.toBeNull();
    await expect(provider(404).getTenantCreationLimit()).resolves.toBeNull();
    await expect(provider(403).getTenantCreationLimit()).resolves.toBeNull();
  });

  it("still rejects any other failure", async () => {
    await expect(provider(500).getTenantDeploymentOptions()).rejects.toThrow(
      "no",
    );
  });
});
