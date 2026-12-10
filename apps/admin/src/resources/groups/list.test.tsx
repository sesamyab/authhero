import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  CoreAdminContext,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { installDomPolyfills } from "@/test/helpers";
import { GroupList } from "./list";

// The vendored admin-kit pieces import `react-router`, which vitest resolves to
// a second router instance with no router in context. Point them at the one
// the test router provides.
vi.mock("react-router", async () => await import("react-router-dom"));
// The real button reads the resource definition, which only <Admin> registers.
vi.mock("@/components/admin/create-button", () => ({
  CreateButton: () => <a href="/groups/create">Create</a>,
}));

afterEach(cleanup);

beforeAll(installDomPolyfills);

describe("GroupList", () => {
  it("offers no column sorting, which the groups endpoint does not support", async () => {
    const getList = vi.fn(() =>
      Promise.resolve({
        data: [
          {
            id: "grp_1",
            name: "Eng",
            type: "tenant",
            description: "Engineers",
            created_at: "2026-12-01T00:00:00.000Z",
          },
        ],
        total: 1,
      }),
    );
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this list makes
      getList,
    });

    const { container } = render(
      <TestMemoryRouter initialEntries={["/groups"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <ResourceContextProvider value="groups">
            <GroupList />
          </ResourceContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );

    expect(await screen.findByText("Eng")).toBeTruthy();
    expect(container.querySelectorAll("th button[data-field]")).toHaveLength(0);
  });
});
