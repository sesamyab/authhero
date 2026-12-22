// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CoreAdminContext,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { TenantProvider } from "@/TenantContext";
import {
  DOMAINS_STORAGE_KEY,
  SELECTED_DOMAIN_STORAGE_KEY,
} from "@/utils/domainUtils";
import { TenantInfo } from "../dashboard/TenantInfo";
import { ClientLoginButton, resolveLoginBaseUrl } from "./login-button";

const fetchMock = vi.fn<typeof fetch>();
const openMock = vi.fn<typeof window.open>();

beforeEach(() => {
  localStorage.clear();
  // No configured domain, whatever this checkout's Vite env says.
  window.__AUTHHERO_ADMIN_CONFIG__ = {
    domain: "",
    clientId: "",
    apiUrl: "",
    useTenantSubdomains: "",
  };
  fetchMock.mockReset();
  openMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "open").mockImplementation(openMock);
});

afterEach(() => {
  cleanup();
  delete window.__AUTHHERO_ADMIN_CONFIG__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A login window that records where it was sent. */
function fakeWindow() {
  const win = {
    opener: window as Window | null,
    location: { href: "about:blank" },
    close: vi.fn(),
  };
  openMock.mockReturnValue(win as unknown as Window);
  return win;
}

/**
 * The admin on a deployment whose API host differs from its issuer host.
 * Every test uses its own API host, so none sees another's cached probe.
 */
function connect(
  apiHost: string,
  servedOrigins: string[],
  { useTenantSubdomains = false } = {},
) {
  localStorage.setItem(
    DOMAINS_STORAGE_KEY,
    JSON.stringify([
      {
        url: "token.example.com",
        connectionMethod: "login",
        restApiUrl: `https://${apiHost}`,
        useTenantSubdomains,
      },
    ]),
  );
  localStorage.setItem(SELECTED_DOMAIN_STORAGE_KEY, "token.example.com");
  fetchMock.mockImplementation(async (input) => {
    const { origin } = new URL(String(input));
    if (origin === `https://${apiHost}`) {
      return Response.json({ issuer: "https://token.example.com/" });
    }
    if (servedOrigins.includes(origin)) {
      return Response.json({ issuer: `${origin}/` });
    }
    throw new TypeError("Failed to fetch");
  });
}

function renderAdmin(
  ui: React.ReactNode,
  customDomain?: { status: string; domain: string },
  customDomainsFail = false,
) {
  const domains = customDomain ? [{ id: "cd_1", ...customDomain }] : [];
  const dataProvider = testDataProvider({
    getList: vi.fn(() =>
      customDomainsFail
        ? Promise.reject(new Error("Forbidden"))
        : Promise.resolve({ data: domains, total: domains.length }),
    ) as never,
    getOne: vi.fn((resource: string) =>
      Promise.resolve({
        data:
          resource === "settings"
            ? { id: "settings", default_client_id: "app_default" }
            : domains[0],
      }),
    ) as never,
  });
  return render(
    <TestMemoryRouter>
      <CoreAdminContext dataProvider={dataProvider}>
        <TenantProvider tenantId="acme">{ui}</TenantProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
}

const appButton = (
  <RecordContextProvider value={{ id: "app_1", app_type: "regular_web" }}>
    <ClientLoginButton />
  </RecordContextProvider>
);

const tryLogin = () =>
  fireEvent.click(screen.getByRole("button", { name: "Try login" }));

const loginUrl = (base: string, clientId = "app_1") =>
  `${base}/authorize?client_id=${clientId}&redirect_uri=${base}/u2/info&scope=profile%20email%20openid&state=1234&response_type=code&prompt=login`;

describe("Try login on an application", () => {
  it("opens the window at once, then sends it to the tenant's own host", async () => {
    connect("api-a.example.com", ["https://acme.token.example.com"]);
    const win = fakeWindow();
    renderAdmin(appButton);

    tryLogin();
    expect(openMock).toHaveBeenCalledWith("about:blank", "_blank");

    await waitFor(() =>
      expect(win.location.href).toBe(
        loginUrl("https://acme.token.example.com"),
      ),
    );
    expect(win.opener).toBeNull();
  });

  it("prefers a ready custom domain, without probing", async () => {
    connect("api-b.example.com", ["https://acme.token.example.com"]);
    const win = fakeWindow();
    renderAdmin(appButton, { status: "ready", domain: "login.example.org" });

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(loginUrl("https://login.example.org")),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the tenant host while the custom domain is pending", async () => {
    connect("api-c.example.com", ["https://acme.token.example.com"]);
    const win = fakeWindow();
    renderAdmin(appButton, { status: "pending", domain: "login.example.org" });

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(
        loginUrl("https://acme.token.example.com"),
      ),
    );
  });

  it("uses the tenant host when custom domains can't be read", async () => {
    connect("api-d.example.com", ["https://acme.token.example.com"]);
    const win = fakeWindow();
    renderAdmin(appButton, undefined, true);

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(
        loginUrl("https://acme.token.example.com"),
      ),
    );
  });

  it("falls back to the API base when the tenant host isn't served", async () => {
    connect("api-e.example.com", []);
    const win = fakeWindow();
    renderAdmin(appButton);

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(loginUrl("https://api-e.example.com")),
    );
    expect(win.close).not.toHaveBeenCalled();
  });

  it("asks the shared API base for the issuer with tenant subdomains on", async () => {
    connect("api-h.example.com", ["https://acme.token.example.com"], {
      useTenantSubdomains: true,
    });
    const win = fakeWindow();
    renderAdmin(appButton);

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(
        loginUrl("https://acme.token.example.com"),
      ),
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api-h.example.com/.well-known/openid-configuration",
    );
  });

  it("falls back to the tenant's API subdomain when subdomains are on", async () => {
    connect("api-i.example.com", [], { useTenantSubdomains: true });
    const win = fakeWindow();
    renderAdmin(appButton);

    tryLogin();

    await waitFor(() =>
      expect(win.location.href).toBe(
        loginUrl("https://acme.api-i.example.com"),
      ),
    );
  });

  it("closes the window when there is no host at all", async () => {
    const win = fakeWindow();
    renderAdmin(appButton);

    tryLogin();

    await waitFor(() => expect(win.close).toHaveBeenCalled());
  });
});

describe("a domain change during the lookup", () => {
  it("keeps the installation the login started on", async () => {
    connect("api-j.example.com", []);
    const dataProvider = testDataProvider({
      getList: vi.fn(() => {
        localStorage.setItem(SELECTED_DOMAIN_STORAGE_KEY, "other.example.org");
        return Promise.resolve({ data: [], total: 0 });
      }) as never,
    });

    expect(await resolveLoginBaseUrl(dataProvider as never, "acme")).toBe(
      "https://api-j.example.com",
    );
  });
});

describe("the dashboard", () => {
  it.each([
    [
      "the tenant's own host",
      "api-f.example.com",
      ["https://acme.token.example.com"],
      "acme.token.example.com",
    ],
    ["the API base", "api-g.example.com", [], "api-g.example.com"],
  ])(
    "shows and links %s, like the application",
    async (_, apiHost, served, host) => {
      connect(apiHost, served);
      renderAdmin(<TenantInfo />);

      const link = await screen.findByRole("link", { name: "Try login" });

      expect(link.getAttribute("href")).toBe(
        loginUrl(`https://${host}`, "app_default"),
      );
      expect(screen.getByText(host)).toBeTruthy();
    },
  );
});
