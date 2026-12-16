import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
  ResourceDefinitionContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { Route, Routes } from "react-router-dom";
import { installDomPolyfills } from "@/test/helpers";
import { DataTable } from "@/components/admin";
import { List } from "@/components/admin/list";

// The vendored admin-kit pieces import `react-router`; point them at the
// router the test provides.
vi.mock("react-router", async () => await import("react-router-dom"));
vi.mock("@/components/admin/create-button", () => ({
  CreateButton: () => <a href="/roles/create">Create</a>,
}));

afterEach(cleanup);
beforeAll(installDomPolyfills);

function renderList(getList: ReturnType<typeof vi.fn>, url = "/roles") {
  const dataProvider = testDataProvider({ getList: getList as never });
  render(
    <TestMemoryRouter initialEntries={[url]}>
      <CoreAdminContext dataProvider={dataProvider}>
        <ResourceDefinitionContextProvider
          definitions={{ roles: { name: "roles", hasCreate: true } }}
        >
          <ResourceContextProvider value="roles">
            <Routes>
              <Route
                path="/roles"
                element={
                  <List
                    emptyState={{ description: "Roles bundle permissions." }}
                  >
                    <DataTable>
                      <DataTable.Col source="name" />
                    </DataTable>
                  </List>
                }
              />
            </Routes>
          </ResourceContextProvider>
        </ResourceDefinitionContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
}

describe("List", () => {
  it("explains an empty resource and offers to create one", async () => {
    renderList(vi.fn(() => Promise.resolve({ data: [], total: 0 })));
    expect(await screen.findByText("Roles bundle permissions.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create" })).toBeTruthy();
    expect(screen.queryByText("No results found.")).toBeNull();
  });

  it("shows the table's no-matches state for a search that matches nothing", async () => {
    renderList(
      vi.fn(() => Promise.resolve({ data: [], total: 0 })),
      `/roles?filter=${encodeURIComponent(JSON.stringify({ q: "zzz" }))}`,
    );
    expect(await screen.findByText("No matches")).toBeTruthy();
    // The list stays: its description is in the header, not an empty state.
    expect(screen.queryByText(/No roles yet/i)).toBeNull();
  });

  it("shows a failed load as an error with a retry", async () => {
    const getList = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("HTTP 500"), {
          body: { message: "Database unavailable" },
        }),
      )
      .mockResolvedValue({ data: [{ id: "r1", name: "editor" }], total: 1 });
    renderList(getList);

    expect(await screen.findByText("Database unavailable")).toBeTruthy();
    expect(screen.queryByText(/No roles yet/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("editor")).toBeTruthy());
  });
});
