import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { CoreAdminContext, Form, TestMemoryRouter } from "ra-core";

const { clientsUpdate } = vi.hoisted(() => ({ clientsUpdate: vi.fn() }));

vi.mock("@/authProvider", () => ({
  createManagementClient: vi.fn(async () => ({
    clients: { update: clientsUpdate },
  })),
  resolveAccessToken: vi.fn(async () => "test-token"),
}));

import auth0DataProvider from "@/auth0DataProvider";
import { transformClient } from "../edit";
import { BackchannelLogoutSection } from "./backchannel-logout-section";
import { DetailsTab } from "./details-tab";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const TITLE = "OpenID Connect Back-Channel Logout";
const STORED_URL = "https://app.example.com/logout";

const initiators = { mode: "custom", selected_initiators: ["rp-logout"] };

function renderForm(
  record: { id: string } & Record<string, unknown>,
  children = <BackchannelLogoutSection />,
) {
  const onSubmit = vi.fn();
  render(
    <TestMemoryRouter>
      <CoreAdminContext>
        <Form record={record} onSubmit={onSubmit}>
          {children}
          <button type="submit">Save</button>
        </Form>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return onSubmit;
}

// The text box of the URI list, found through its label.
function uriInput() {
  const label = screen.getByText("Back-Channel Logout URI");
  const field = label.closest('[data-slot="form-item"]');
  const input = field?.querySelector("input");
  if (!input) throw new Error("Back-Channel Logout URI input not found");
  return input;
}

function typeUri(url: string) {
  const input = uriInput();
  fireEvent.change(input, { target: { value: url } });
  fireEvent.keyDown(input, { key: "Enter" });
}

async function submitted(onSubmit: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  const [values]: unknown[] = onSubmit.mock.calls[0] ?? [];
  return values as Record<string, unknown>;
}

describe("BackchannelLogoutSection", () => {
  it("adds a URI and keeps the rest of oidc_logout", async () => {
    const onSubmit = renderForm({
      id: "client_1",
      oidc_logout: { backchannel_logout_initiators: initiators },
    });

    typeUri("https://app.example.com/logout");

    expect(await submitted(onSubmit)).toEqual({
      id: "client_1",
      oidc_logout: {
        backchannel_logout_initiators: initiators,
        backchannel_logout_urls: ["https://app.example.com/logout"],
      },
    });
  });

  it("unsubscribes with an empty list when the URI is removed", async () => {
    const onSubmit = renderForm({
      id: "client_1",
      oidc_logout: { backchannel_logout_urls: [STORED_URL] },
    });

    fireEvent.click(screen.getByRole("button", { name: /remove/i }));

    expect(await submitted(onSubmit)).toMatchObject({
      oidc_logout: { backchannel_logout_urls: [] },
    });
  });

  it.each([
    "http://app.example.com/logout",
    "app.example.com/logout",
    "https://",
  ])("refuses to save %s", async (url) => {
    const onSubmit = renderForm({ id: "client_1", oidc_logout: {} });

    typeUri(url);
    fireEvent.click(screen.getByText("Save"));

    expect(
      await screen.findByText(`Must be an https:// URL: ${url}`),
    ).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("offers no initiator choice, which the server does not apply", () => {
    renderForm({
      id: "client_1",
      oidc_logout: { backchannel_logout_initiators: initiators },
    });

    expect(screen.queryByText(/initiators/i)).toBe(null);
    expect(screen.queryByRole("radio")).toBe(null);
    expect(screen.queryByRole("checkbox")).toBe(null);
  });

  it("is hidden for a machine-to-machine client", () => {
    renderForm({ id: "client_1", app_type: "non_interactive" });

    expect(screen.queryByText(TITLE)).toBe(null);
  });

  it("stays visible for a machine-to-machine client with a stored URI", () => {
    renderForm({
      id: "client_1",
      app_type: "non_interactive",
      oidc_logout: { backchannel_logout_urls: [STORED_URL] },
    });

    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText(STORED_URL)).toBeTruthy();
  });
});

describe("saving a client's back-channel logout URI", () => {
  // As the API returns a client: defaults filled in.
  const record = {
    id: "client_1",
    client_id: "client_1",
    name: "App",
    app_type: "regular_web",
    client_secret: "stored-secret",
    token_endpoint_auth_method: "client_secret_basic",
    callbacks: ["https://app.example.com/callback"],
    allowed_logout_urls: [],
    web_origins: [],
    allowed_clients: [],
    grant_types: ["authorization_code"],
    auth0_conformant: true,
    hide_sign_up_disabled_error: false,
    // No email_validation: the tab must show it without writing it.
    client_metadata: { team: "web" },
    addons: {},
    refresh_token: {},
    session_transfer: {},
    oidc_logout: { backchannel_logout_initiators: initiators },
  };

  async function patchBody(data: Record<string, unknown>) {
    clientsUpdate.mockResolvedValue({ client_id: "client_1" });
    const provider = auth0DataProvider(
      "https://api.example.com",
      vi.fn(),
      "tenant-1",
    );
    await provider.update("clients", {
      id: "client_1",
      previousData: record,
      data: transformClient(data),
    });
    return clientsUpdate.mock.calls;
  }

  it("sends oidc_logout and no other field", async () => {
    const onSubmit = renderForm(record, <DetailsTab />);

    typeUri(STORED_URL);

    expect(await patchBody(await submitted(onSubmit))).toEqual([
      [
        "client_1",
        {
          oidc_logout: {
            backchannel_logout_initiators: initiators,
            backchannel_logout_urls: [STORED_URL],
          },
        },
      ],
    ]);
  });

  it("sends nothing when nothing changed", async () => {
    const onSubmit = renderForm(record, <DetailsTab />);

    expect(
      screen.getByText("Email validation").closest('[data-slot="form-item"]')
        ?.textContent,
    ).toContain("Disabled");
    expect(await patchBody(await submitted(onSubmit))).toEqual([]);
  });
});
