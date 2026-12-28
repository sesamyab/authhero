import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { CoreAdminContext, TestMemoryRouter, testDataProvider } from "ra-core";
import { Route, Routes } from "react-router-dom";
import { authProviderWith, installDomPolyfills } from "@/test/helpers";
import { TenantOperations } from "./operations";

beforeAll(installDomPolyfills);
afterEach(cleanup);

it("starts no other operation while a rate limit is being saved", async () => {
  let finishSaving = () => {};
  const setTenantRateLimit = vi.fn(
    () => new Promise<void>((resolve) => (finishSaving = resolve)),
  );
  render(
    <TestMemoryRouter initialEntries={["/tenants/acme/operations"]}>
      <CoreAdminContext
        dataProvider={testDataProvider({
          getList: (() =>
            Promise.resolve({
              data: [
                { id: "acme", deployment_type: "wfp", config_sync: "synced" },
              ],
              total: 1,
            })) as never,
          getTenantDeploymentOptions: () =>
            Promise.resolve({ management_api_rate_limit_tiers: ["standard"] }),
          listTenantOperations: () => Promise.resolve({ operations: [] }),
          getConfigSyncStatus: () =>
            Promise.resolve({
              tenant_id: "acme",
              config_sync: "synced",
              chain: ["control"],
              inherited: {},
            }),
          createTenantOperation: () =>
            Promise.resolve({ id: "op_1", status: "succeeded" }),
          setTenantRateLimit,
        })}
        authProvider={authProviderWith(["update:tenants"])}
      >
        <Routes>
          <Route
            path="/tenants/:tenantId/operations"
            element={<TenantOperations />}
          />
        </Routes>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  const states = () =>
    ["Redeploy", "Sync config", "Preview sync", "Detach"].map((name) =>
      screen.getByRole("button", { name }).hasAttribute("disabled"),
    );

  fireEvent.keyDown(await screen.findByRole("combobox", { name: "Tier" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("option", { name: "standard" }));
  await screen.findByRole("button", { name: "Detach" });
  expect(states()).toEqual([false, false, false, false]);

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(setTenantRateLimit).toHaveBeenCalled());
  expect(states()).toEqual([true, true, true, true]);

  finishSaving();
  await waitFor(() => expect(states()).toEqual([false, false, false, false]));
});
