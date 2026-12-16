import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CoreAdminContext,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { Route, Routes } from "react-router-dom";
import { installDomPolyfills } from "@/test/helpers";
import { ConnectionEdit } from "./edit";

vi.mock("@/components/admin/cancel-button", () => ({
  CancelButton: () => null,
}));
vi.mock("./try-connection-button", () => ({
  TryConnectionButton: () => null,
}));
vi.mock("@/components/inheritance/InheritedDeleteButton", () => ({
  InheritedDeleteButton: () => null,
}));

beforeAll(installDomPolyfills);
afterEach(cleanup);

// What GET returns: the stored secret only as a masked hint.
const storedOptions = {
  client_id: "workspace-client",
  client_secret_hint: "GOCS••••••••",
  domain: "acme.com",
  domain_aliases: ["acme.se"],
  tenant_domain: "acme.com",
  enforced_domains: ["acme.com"],
  map_user_id_to_id: true,
  api_enable_users: false,
  set_user_root_attributes: "on_first_login",
};

function renderEdit(options: Record<string, unknown>) {
  const record = {
    id: "con_workspace",
    name: "acme",
    strategy: "google-apps",
    options,
  };
  const update = vi.fn(async (_resource, { data }) => ({ data }));
  render(
    <TestMemoryRouter initialEntries={["/connections/con_workspace"]}>
      <CoreAdminContext
        dataProvider={testDataProvider({
          getOne: async () => ({ data: structuredClone(record) as never }),
          update,
        })}
      >
        <ResourceContextProvider value="connections">
          <Routes>
            <Route path="/connections/:id" element={<ConnectionEdit />} />
          </Routes>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return update;
}

const toggleLabel = /Skip HRD for plus-addresses/;

async function toggleAndSave() {
  fireEvent.click(await screen.findByRole("switch", { name: toggleLabel }));
  const button = screen.getByRole("button", { name: /save/i });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
}

it.each([
  [undefined, true],
  [false, true],
  [true, false],
])(
  "saves hrd_skip_plus_addresses %j as %j, keeping the other options",
  async (stored, saved) => {
    const update = renderEdit({
      ...storedOptions,
      hrd_skip_plus_addresses: stored,
    });
    await toggleAndSave();
    await waitFor(() => expect(update).toHaveBeenCalled());

    const { options } = update.mock.calls[0][1].data;
    expect(options).toMatchObject({
      ...storedOptions,
      hrd_skip_plus_addresses: saved,
    });
    // Left out, so the server keeps the stored secret.
    expect(options).not.toHaveProperty("client_secret");
  },
  15_000,
);
