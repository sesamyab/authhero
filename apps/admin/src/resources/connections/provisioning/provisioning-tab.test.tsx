import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import {
  CoreAdminContext,
  Form,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import type {
  ScimConfigurationRecord,
  ScimTokenRecord,
} from "@/auth0DataProvider";

vi.mock("./scim-endpoint", () => ({
  useScimEndpoints: (connectionId: string) => ({
    endpoints: [
      {
        url: `https://login.example.com/scim/v2/connections/${connectionId}`,
        source: "custom_domain",
      },
    ],
    tenantUnresolvable: false,
    isPending: false,
  }),
}));

import { ProvisioningTab } from "./provisioning-tab";

afterEach(cleanup);
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const DEFAULTS = {
  user_id_attribute: "userName",
  mapping: [
    { scim: "userName", auth0: "email" },
    { scim: "name.givenName", auth0: "given_name" },
  ],
};

function configuration(
  overrides: Partial<ScimConfigurationRecord> = {},
): ScimConfigurationRecord {
  return {
    connection_id: "con_1",
    connection_name: "example-sso",
    strategy: "samlp",
    user_id_attribute: "userName",
    mapping: [{ scim: "userName", auth0: "email" }],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const TOKEN: ScimTokenRecord = {
  token_id: "tok_existing",
  scopes: [],
  created_at: "2026-01-01T00:00:00.000Z",
  last_used_at: "2026-02-01T00:00:00.000Z",
  valid_until: "2020-01-01T00:00:00.000Z",
};

const httpError = (httpStatus: number) =>
  Object.assign(new Error(`HTTP ${httpStatus}`), { httpStatus });

function createProvider(state: {
  config?: ScimConfigurationRecord | null;
  tokens?: ScimTokenRecord[];
  defaultsError?: Error;
  configError?: Error;
}) {
  let config = state.config ?? null;
  let tokens = state.tokens ?? [];
  const provider = {
    ...testDataProvider(),
    getScimDefaultMapping: vi.fn(async () => {
      if (state.defaultsError) throw state.defaultsError;
      return DEFAULTS;
    }),
    getScimConfiguration: vi.fn(async () => {
      if (state.configError) throw state.configError;
      return config;
    }),
    createScimConfiguration: vi.fn(async () => {
      config = configuration();
      return config;
    }),
    updateScimConfiguration: vi.fn(
      async (
        _id: string,
        input: Partial<
          Pick<ScimConfigurationRecord, "user_id_attribute" | "mapping">
        >,
      ) => {
        config = configuration({
          ...input,
          updated_at: "2026-03-01T00:00:00.000Z",
        });
        return config;
      },
    ),
    deleteScimConfiguration: vi.fn(async () => {
      config = null;
      tokens = [];
    }),
    listScimTokens: vi.fn(async () => tokens),
    createScimToken: vi.fn(
      async (
        _id: string,
        input: { scopes?: string[]; valid_until?: string },
      ) => {
        const created: ScimTokenRecord = {
          token_id: "tok_new",
          scopes: input.scopes ?? [],
          valid_until: input.valid_until,
          created_at: "2026-03-01T00:00:00.000Z",
        };
        tokens = [...tokens, created];
        return { ...created, token: "scim-secret-value" };
      },
    ),
    deleteScimToken: vi.fn(async (_id: string, tokenId: string) => {
      tokens = tokens.filter((t) => t.token_id !== tokenId);
    }),
  };
  return provider;
}

function renderTab(
  provider: ReturnType<typeof createProvider>,
  record: Record<string, unknown> = {
    id: "con_1",
    name: "example-sso",
    strategy: "samlp",
    options: {},
  },
) {
  const queryClient = new QueryClient();
  const onSubmit = vi.fn();
  render(
    <TestMemoryRouter>
      <CoreAdminContext dataProvider={provider} queryClient={queryClient}>
        <Form record={record} onSubmit={onSubmit}>
          <ProvisioningTab />
        </Form>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return { queryClient, onSubmit };
}

describe("ProvisioningTab", () => {
  it("says so when the server has no SCIM support", async () => {
    renderTab(createProvider({ defaultsError: httpError(404) }));
    expect(
      await screen.findByText("SCIM is not available on this server"),
    ).toBeTruthy();
    expect(screen.queryByText("Turn on SCIM")).toBe(null);
  });

  it("names the missing permission on a 403", async () => {
    renderTab(createProvider({ configError: httpError(403) }));
    expect(await screen.findByText("No access to SCIM settings")).toBeTruthy();
    expect(screen.getByText("read:scim_config")).toBeTruthy();
  });

  it("offers retry for any other failure", async () => {
    const provider = createProvider({ configError: httpError(500) });
    renderTab(provider);
    expect(
      await screen.findByText("Could not load SCIM settings"),
    ).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("turns SCIM on with the server's defaults and shows the endpoint", async () => {
    const provider = createProvider({});
    renderTab(provider);

    fireEvent.click(await screen.findByText("Turn on SCIM"));

    expect(await screen.findByText("SCIM endpoint")).toBeTruthy();
    // No body, so the server picks the default for this strategy.
    expect(provider.createScimConfiguration).toHaveBeenCalledWith("con_1");
    expect(screen.getByTestId("scim-endpoint-url").textContent).toBe(
      "https://login.example.com/scim/v2/connections/con_1",
    );
    expect(await screen.findByText(/No tokens yet/)).toBeTruthy();
  });

  it("lists tokens with their dates and flags expired ones", async () => {
    renderTab(createProvider({ config: configuration(), tokens: [TOKEN] }));
    const row = (await screen.findByText("tok_existing")).closest("tr");
    expect(row).toBeTruthy();
    if (!row) return;
    expect(within(row).getByText("All operations")).toBeTruthy();
    expect(within(row).getByText("Expired")).toBeTruthy();
  });

  it("shows a new token's secret once and keeps it out of the query cache", async () => {
    const provider = createProvider({ config: configuration() });
    const { queryClient } = renderTab(provider);

    fireEvent.click(await screen.findByText("Create token"));
    fireEvent.click(screen.getByRole("radio", { name: "Only these" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "get:users" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "patch:users" }));
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    const secret = await screen.findByLabelText("SCIM token");
    expect(secret).toHaveProperty("value", "scim-secret-value");
    expect(screen.getByText("Copy the token now")).toBeTruthy();

    const [, input] = provider.createScimToken.mock.calls[0] ?? [];
    expect(input?.scopes).toEqual(["get:users", "patch:users"]);
    const days =
      (new Date(input?.valid_until ?? 0).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(365);

    await screen.findByText("tok_new");
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    );
    expect(cached).not.toContain("scim-secret-value");
    expect(
      JSON.stringify(queryClient.getMutationCache().getAll()),
    ).not.toContain("scim-secret-value");

    fireEvent.click(screen.getByText("I have copied the token"));
    await waitFor(() =>
      expect(screen.queryByLabelText("SCIM token")).toBe(null),
    );
    expect(document.body.innerHTML).not.toContain("scim-secret-value");
  }, 15_000);

  it("can't be dismissed while the token is created, and reopens empty", async () => {
    const provider = createProvider({ config: configuration() });
    let finish: (value: ScimTokenRecord & { token: string }) => void = () => {};
    provider.createScimToken.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderTab(provider);

    fireEvent.click(await screen.findByText("Create token"));
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const pending = await screen.findByRole("button", { name: "Creating…" });
    expect(pending).toHaveProperty("disabled", true);

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveProperty("disabled", true);
    fireEvent.click(cancel);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();

    finish({
      token_id: "tok_new",
      scopes: [],
      created_at: "2026-03-01T00:00:00.000Z",
      token: "scim-secret-value",
    });
    expect(await screen.findByLabelText("SCIM token")).toHaveProperty(
      "value",
      "scim-secret-value",
    );

    fireEvent.click(screen.getByText("I have copied the token"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));

    fireEvent.click(screen.getByText("Create token"));
    expect(await screen.findByText("Create SCIM token")).toBeTruthy();
    expect(screen.queryByLabelText("SCIM token")).toBe(null);
    expect(document.body.innerHTML).not.toContain("scim-secret-value");
  }, 15_000);

  it("creates a token that never expires without a valid_until", async () => {
    const provider = createProvider({ config: configuration() });
    renderTab(provider);

    fireEvent.click(await screen.findByText("Create token"));
    fireEvent.change(screen.getByLabelText("Expires"), {
      target: { value: "never" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await screen.findByLabelText("SCIM token");
    expect(provider.createScimToken).toHaveBeenCalledWith("con_1", {
      scopes: [],
    });
  });

  it("revokes a token only after confirmation", async () => {
    const provider = createProvider({
      config: configuration(),
      tokens: [{ ...TOKEN, valid_until: undefined }],
    });
    renderTab(provider);

    fireEvent.click(await screen.findByText("Revoke"));
    expect(await screen.findByText("Revoke SCIM token?")).toBeTruthy();
    expect(provider.deleteScimToken).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Revoke token/ }));
    await waitFor(() =>
      expect(provider.deleteScimToken).toHaveBeenCalledWith(
        "con_1",
        "tok_existing",
      ),
    );
    await waitFor(() => expect(screen.queryByText("tok_existing")).toBe(null));
  });

  it("explains what turning SCIM off stops before deleting it", async () => {
    const provider = createProvider({
      config: configuration(),
      tokens: [TOKEN, { ...TOKEN, token_id: "tok_2" }],
    });
    renderTab(provider);
    await screen.findByText("tok_existing");

    fireEvent.click(screen.getByRole("button", { name: /Turn off/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("all 2 of its tokens");
    expect(dialog.textContent).toContain("keep their access here");
    expect(dialog.textContent).toContain("They are not deleted or blocked");

    fireEvent.click(
      within(dialog).getByRole("button", { name: /Turn off SCIM/ }),
    );
    await waitFor(() =>
      expect(provider.deleteScimConfiguration).toHaveBeenCalledWith("con_1"),
    );
    expect(await screen.findByText("Turn on SCIM")).toBeTruthy();
  });

  it("edits the user id attribute and mapping, warns about changing it, and resets to the default", async () => {
    const provider = createProvider({
      config: configuration({
        user_id_attribute: "externalId",
        mapping: [{ scim: "custom.attr", auth0: "nickname" }],
      }),
    });
    const { onSubmit } = renderTab(provider);

    const attribute = await screen.findByLabelText("User ID attribute");
    fireEvent.change(attribute, {
      target: { value: "emails[primary eq true].value" },
    });
    expect(
      screen.getByText(/does not\s+change their existing ids/),
    ).toBeTruthy();

    // Enter must not submit the connection form around the tab.
    fireEvent.keyDown(attribute, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Reset to default"));
    expect(attribute).toHaveProperty("value", "userName");
    expect(screen.getByLabelText("SCIM attribute 2")).toHaveProperty(
      "value",
      "name.givenName",
    );

    fireEvent.click(screen.getByLabelText("Remove mapping 2"));
    fireEvent.click(screen.getByText("Save SCIM settings"));
    await waitFor(() =>
      expect(provider.updateScimConfiguration).toHaveBeenCalledWith("con_1", {
        user_id_attribute: "userName",
        mapping: [{ scim: "userName", auth0: "email" }],
      }),
    );
  });

  it("tells SAML admins which attribute the login uses for the user id", async () => {
    renderTab(createProvider({ config: configuration() }), {
      id: "con_1",
      name: "example-sso",
      strategy: "samlp",
      options: { fieldsMap: { user_id: ["uid", "employeeNumber"] } },
    });
    expect(
      await screen.findByText(
        "uid or employeeNumber (Attribute Mapping user_id)",
      ),
    ).toBeTruthy();
  });

  it("is read-only on an inherited connection the parent locked", async () => {
    renderTab(createProvider({ config: configuration(), tokens: [TOKEN] }), {
      id: "con_sy0123456789abcde",
      name: "example-sso",
      strategy: "samlp",
      override: "none",
      options: {},
    });
    await screen.findByText("tok_existing");
    expect(screen.getByText(/parent allows no changes/)).toBeTruthy();
    expect(screen.queryByText("Create token")).toBe(null);
    expect(screen.queryByText("Revoke")).toBe(null);
    expect(screen.queryByRole("button", { name: /Turn off/ })).toBe(null);
    expect(screen.queryByText("Save SCIM settings")).toBe(null);
    expect(screen.getByLabelText("User ID attribute")).toHaveProperty(
      "readOnly",
      true,
    );
    // The endpoint can still be copied.
    expect(screen.getByRole("button", { name: /Copy/ })).toHaveProperty(
      "disabled",
      false,
    );
  });
});
