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
  Form,
  HttpError,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import type { DirectoryProvisioningRequest } from "@/auth0DataProvider";
import { installDomPolyfills } from "@/test/helpers";
import { ProvisioningTab, hasProvisioningTab } from "./provisioning-tab";

afterEach(cleanup);
beforeAll(installDomPolyfills);

const configuration = {
  mapping: [{ auth0: "email", idp: "primaryEmail" }],
  synchronize_automatically: false,
  synchronize_groups: "selected",
  last_synchronization_at: "2026-12-01T10:00:00.000Z",
  last_synchronization_status: "failed",
  last_synchronization_error: '2 groups are named "Staff"',
};

function renderTab(
  answer: (request: DirectoryProvisioningRequest) => unknown,
  options: Record<string, unknown> = {},
) {
  const directoryProvisioning = vi.fn(
    async (_id: string, request: DirectoryProvisioningRequest = {}) =>
      answer(request),
  );
  const connection = {
    id: "con_1",
    strategy: "google-apps",
    options: { api_enable_users: true, ...options },
  };
  render(
    <TestMemoryRouter>
      <CoreAdminContext
        dataProvider={{ ...testDataProvider(), directoryProvisioning }}
      >
        <RecordContextProvider value={connection}>
          <Form>
            <ProvisioningTab />
          </Form>
        </RecordContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return directoryProvisioning;
}

describe("directory sync on the Provisioning tab", () => {
  it("is shown for Google Workspace connections", () => {
    expect(hasProvisioningTab("google-apps")).toBe(true);
    expect(hasProvisioningTab("google-oauth2")).toBe(false);
  });

  it("offers to enable directory sync when the connection has none", async () => {
    let enabled = false;
    const call = renderTab(({ method }) => {
      if (method === "POST") enabled = true;
      if (!enabled) throw new HttpError("Not found", 404);
      return { ...configuration, synchronize_groups: "off" };
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Enable directory sync" }),
    );
    await screen.findByText("Last synchronization");
    expect(call).toHaveBeenCalledWith("con_1", { method: "POST", body: {} });
  });

  it("shows why the last synchronization failed", async () => {
    renderTab(({ path }) =>
      path === "synchronized-groups" ? { groups: [] } : configuration,
    );
    expect(await screen.findByText("failed")).toBeTruthy();
    expect(screen.getByText('2 groups are named "Staff"')).toBeTruthy();
  });

  it("shows every selected group, and adds and removes them", async () => {
    const call = renderTab(({ path, query, method }) => {
      if (path !== "synchronized-groups") return configuration;
      if (method) return undefined;
      return query?.from
        ? { groups: [{ id: "g2", name: "Sales" }] }
        : { groups: [{ id: "g1", name: "Staff" }], next: "cursor" };
    });
    await screen.findByText("Sales");
    expect(screen.getByText("Staff")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Google group id"), {
      target: { value: " g3 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("con_1", {
        path: "synchronized-groups",
        method: "POST",
        body: { groups: [{ id: "g3" }] },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Remove Staff" }),
      ).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Staff" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("con_1", {
        path: "synchronized-groups",
        method: "DELETE",
        body: { groups: [{ id: "g1" }] },
      }),
    );
  });

  it("starts a synchronization", async () => {
    const call = renderTab(({ path }) =>
      path === "synchronized-groups" ? { groups: [] } : configuration,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Synchronize now" }),
    );
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("con_1", {
        path: "synchronizations",
        method: "POST",
      }),
    );
  });

  it.each([
    [undefined, true],
    ["on_each_login", true],
    ["never_on_login", false],
  ])("with set_user_root_attributes %s, warns: %s", async (value, warns) => {
    renderTab(
      ({ path }) =>
        path === "synchronized-groups" ? { groups: [] } : configuration,
      { set_user_root_attributes: value },
    );
    await screen.findByText("Last synchronization");
    expect(
      !!screen.queryByText("Set User Root Attributes should be Never On Login"),
    ).toBe(warns);
  });
});
