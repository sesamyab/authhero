import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  CoreAdminContext,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { RolesTab } from "./roles-tab";

// Radix Select relies on pointer-capture / scroll APIs jsdom does not implement.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  globalThis.ResizeObserver ||= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const TENANT_PATH = "groups/g1/roles";
const ORG_PATH = "organizations/org1/groups/g1/roles";

describe("group RolesTab", () => {
  it("ignores a slow response for a scope that is no longer selected", async () => {
    let resolveOrg: (value: {
      data: unknown[];
      total: number;
    }) => void = () => {};
    const orgResponse = new Promise<{ data: unknown[]; total: number }>(
      (resolve) => {
        resolveOrg = resolve;
      },
    );
    const getList = vi.fn((resource: string) => {
      if (resource === "organizations") {
        return Promise.resolve({
          data: [{ id: "org1", name: "Org One" }],
          total: 1,
        });
      }
      if (resource === ORG_PATH) return orgResponse;
      if (resource === TENANT_PATH) {
        return Promise.resolve({
          data: [{ id: "rol_tenant", name: "tenant-role" }],
          total: 1,
        });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    const deleteFn = vi.fn(() => Promise.resolve({ data: {} }));
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this tab makes
      getList,
      // @ts-expect-error the mock returns one concrete record
      delete: deleteFn,
    });

    render(
      <TestMemoryRouter initialEntries={["/groups/g1"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <RecordContextProvider value={{ id: "g1", name: "Group" }}>
            <RolesTab />
          </RecordContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );
    expect(await screen.findByText("tenant-role")).toBeTruthy();

    // Switch to the organization (its response stays pending), then back.
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "Org One" }));
    await waitFor(() =>
      expect(getList).toHaveBeenCalledWith(ORG_PATH, expect.anything()),
    );
    expect(screen.queryByText("tenant-role")).toBeNull();

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(
      await screen.findByRole("option", { name: "Tenant (all tokens)" }),
    );
    expect(await screen.findByText("tenant-role")).toBeTruthy();

    // The organization response arrives late and must not replace the table.
    resolveOrg({ data: [{ id: "rol_org", name: "org-role" }], total: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("org-role")).toBeNull();
    expect(screen.getByText("tenant-role")).toBeTruthy();

    // A remove targets the scope the shown roles were loaded for.
    fireEvent.click(screen.getByRole("button", { name: "Remove role" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteFn).toHaveBeenCalledTimes(1));
    expect(deleteFn).toHaveBeenCalledWith(
      TENANT_PATH,
      expect.objectContaining({ id: "rol_tenant" }),
    );
  });

  it("asks for every organization in the scope picker", async () => {
    const getList = vi.fn((resource: string) =>
      Promise.resolve(
        resource === "organizations"
          ? { data: [{ id: "org1", name: "Org One" }], total: 1 }
          : { data: [], total: 0 },
      ),
    );
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this tab makes
      getList,
    });

    render(
      <TestMemoryRouter initialEntries={["/groups/g1"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <RecordContextProvider value={{ id: "g1", name: "Group" }}>
            <RolesTab />
          </RecordContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );

    await waitFor(() =>
      expect(getList).toHaveBeenCalledWith(
        "organizations",
        expect.objectContaining({ meta: { allRows: true } }),
      ),
    );
  });

  it("keeps a removal's refresh from stalling another scope's load", async () => {
    function deferred<T>() {
      let resolve: (value: T) => void = () => {};
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }
    const orgList = deferred<{ data: unknown[]; total: number }>();
    const deletion = deferred<{ data: unknown }>();
    const getList = vi.fn((resource: string) => {
      if (resource === "organizations") {
        return Promise.resolve({
          data: [{ id: "org1", name: "Org One" }],
          total: 1,
        });
      }
      if (resource === ORG_PATH) return orgList.promise;
      if (resource === TENANT_PATH) {
        return Promise.resolve({
          data: [{ id: "rol_tenant", name: "tenant-role" }],
          total: 1,
        });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this tab makes
      getList,
      // @ts-expect-error the mock returns one concrete record
      delete: vi.fn(() => deletion.promise),
    });

    render(
      <TestMemoryRouter initialEntries={["/groups/g1"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <RecordContextProvider value={{ id: "g1", name: "Group" }}>
            <RolesTab />
          </RecordContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );
    expect(await screen.findByText("tenant-role")).toBeTruthy();

    // Start removing a tenant role, then switch to the organization while
    // both the DELETE and the organization's roles are pending.
    fireEvent.click(screen.getByRole("button", { name: "Remove role" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "Org One" }));
    await waitFor(() =>
      expect(getList).toHaveBeenCalledWith(ORG_PATH, expect.anything()),
    );

    // The DELETE resolves first and refreshes the tenant scope.
    deletion.resolve({ data: { id: "rol_tenant" } });
    await waitFor(() =>
      expect(
        getList.mock.calls.filter(([resource]) => resource === TENANT_PATH),
      ).toHaveLength(2),
    );

    // The organization's response still lands.
    orgList.resolve({ data: [{ id: "rol_org", name: "org-role" }], total: 1 });
    expect(await screen.findByText("org-role")).toBeTruthy();
    expect(screen.queryByText("tenant-role")).toBeNull();
  });
});
