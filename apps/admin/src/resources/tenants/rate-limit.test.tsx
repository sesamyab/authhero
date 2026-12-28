import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { CoreAdminContext, TestMemoryRouter, testDataProvider } from "ra-core";
import { authProviderWith, installDomPolyfills } from "@/test/helpers";
import { Notification } from "@/components/admin/notification";
import { RateLimitCard } from "./rate-limit";

beforeAll(installDomPolyfills);
afterEach(cleanup);

const synced = {
  id: "acme",
  deployment_type: "wfp",
  config_sync: "synced",
  management_api_rate_limit: null as string | null,
};

function renderCard(
  tenant: Partial<typeof synced> = {},
  {
    permissions = ["update:tenants"],
    // `null`: the server does not list any.
    tiers = ["standard", "high"] as string[] | null,
    operation = { id: "op_1", status: "succeeded" } as Record<string, unknown>,
    setTenantRateLimit = vi.fn(() => Promise.resolve()),
    disabled = false,
  } = {},
) {
  let row = { ...synced, ...tenant };
  const createTenantOperation = vi.fn(() => Promise.resolve(operation));
  const getList = vi.fn(() =>
    Promise.resolve({ data: [{ id: "acme-2" }, row], total: 2 }),
  );
  const onOperation = vi.fn();
  const onSavingChange = vi.fn();
  const ui = (refreshToken: string) => (
    <TestMemoryRouter>
      <CoreAdminContext
        dataProvider={testDataProvider({
          getList: getList as never,
          getTenantDeploymentOptions: () =>
            Promise.resolve({
              deployment_types: ["wfp"],
              default_deployment_type: "wfp",
              ...(tiers && { management_api_rate_limit_tiers: tiers }),
            }),
          setTenantRateLimit,
          createTenantOperation,
        })}
        authProvider={authProviderWith(permissions)}
      >
        <RateLimitCard
          tenantId="acme"
          disabled={disabled}
          onOperation={onOperation}
          onSavingChange={onSavingChange}
          refreshToken={refreshToken}
        />
        <Notification />
      </CoreAdminContext>
    </TestMemoryRouter>
  );
  const { rerender } = render(ui("op_0:succeeded"));
  return {
    setTenantRateLimit,
    createTenantOperation,
    getList,
    onOperation,
    onSavingChange,
    /** Changes the tenant on the server, unknown to the page. */
    changeOnServer: (changes: Partial<typeof synced>) => {
      row = { ...row, ...changes };
    },
    operationsChanged: () => rerender(ui("op_1:succeeded")),
  };
}

async function choose(option: string) {
  fireEvent.keyDown(await screen.findByRole("combobox", { name: "Tier" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}
const save = () => screen.getByRole("button", { name: "Save" });
const isDisabled = (element: HTMLElement) => element.hasAttribute("disabled");

describe("RateLimitCard", () => {
  it("saves the tier, then syncs a synced tenant", async () => {
    const calls = renderCard();
    expect((await screen.findByRole("combobox")).textContent).toBe("No limit");
    expect(isDisabled(save())).toBe(true);

    await choose("standard");
    fireEvent.click(save());

    await screen.findByText(/Rate limit saved\. It can take a minute/);
    expect(calls.setTenantRateLimit).toHaveBeenCalledWith("acme", "standard");
    expect(calls.createTenantOperation).toHaveBeenCalledWith(
      "acme",
      "sync-defaults",
    );
    expect(calls.setTenantRateLimit.mock.invocationCallOrder[0]).toBeLessThan(
      calls.createTenantOperation.mock.invocationCallOrder[0]!,
    );
    expect(calls.onOperation).toHaveBeenCalled();
  });

  it("removes the limit", async () => {
    const { setTenantRateLimit } = renderCard({
      management_api_rate_limit: "standard",
    });
    await choose("No limit");
    fireEvent.click(save());
    await waitFor(() =>
      expect(setTenantRateLimit).toHaveBeenCalledWith("acme", null),
    );
  });

  it.each(["inherit-on-read", "detached", null])(
    "redeploys a tenant that is not synced (%s), and says so first",
    async (config_sync) => {
      const { createTenantOperation } = renderCard({
        config_sync: config_sync as string,
      });
      await screen.findByText(/Saving also redeploys the tenant/);
      await choose("high");
      fireEvent.click(save());
      await waitFor(() =>
        expect(createTenantOperation).toHaveBeenCalledWith("acme", "upgrade"),
      );
    },
  );

  it("notices when an operation detached the tenant", async () => {
    const { changeOnServer, operationsChanged } = renderCard();
    await screen.findByText(/Saving also syncs/);
    changeOnServer({ config_sync: "detached" });
    operationsChanged();
    await screen.findByText(/Saving also redeploys the tenant/);
  });

  it("does not sync a tenant that was detached behind the page's back", async () => {
    const { changeOnServer, createTenantOperation } = renderCard();
    await choose("standard");
    changeOnServer({ config_sync: "detached" });
    fireEvent.click(save());
    await screen.findByText(/Rate limit saved/);
    expect(createTenantOperation).toHaveBeenCalledWith("acme", "upgrade");
  });

  it("delivers to a tenant that got its own Worker behind the page's back", async () => {
    const { changeOnServer, createTenantOperation } = renderCard({
      deployment_type: "shared",
    });
    await choose("standard");
    changeOnServer({ deployment_type: "wfp" });
    fireEvent.click(save());
    await screen.findByText(/Rate limit saved/);
    expect(createTenantOperation).toHaveBeenCalledWith("acme", "sync-defaults");
  });

  it("starts no operation for a tenant in the shared database", async () => {
    const { createTenantOperation } = renderCard({ deployment_type: "shared" });
    await choose("standard");
    fireEvent.click(save());
    await screen.findByText(/Rate limit saved/);
    expect(createTenantOperation).not.toHaveBeenCalled();
  });

  it("says when the tier was saved but did not reach the tenant", async () => {
    renderCard(
      {},
      { operation: { id: "op", status: "failed", error: "worker is down" } },
    );
    await choose("standard");
    fireEvent.click(save());
    await screen.findByText(
      /saved, but not delivered to the tenant: worker is down\. Run "Sync config"/,
    );
  });

  it("delivers nothing when the tier could not be saved", async () => {
    const { createTenantOperation, onSavingChange } = renderCard(
      {},
      {
        setTenantRateLimit: vi.fn(() => Promise.reject(new Error("Forbidden"))),
      },
    );
    await choose("standard");
    fireEvent.click(save());
    await screen.findByText("Forbidden");
    expect(createTenantOperation).not.toHaveBeenCalled();
    expect(onSavingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("waits for an operation that is in flight", async () => {
    renderCard({}, { disabled: true });
    await choose("standard");
    expect(isDisabled(save())).toBe(true);
  });

  it("shows a tier the server has no limits for", async () => {
    renderCard({ management_api_rate_limit: "gold" }, { tiers: null });
    expect((await screen.findByRole("combobox")).textContent).toBe(
      "gold (not configured)",
    );
  });

  it("is hidden without tiers, and from users who cannot change it", async () => {
    const { getList } = renderCard({}, { tiers: null });
    await waitFor(() => expect(getList).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("rate-limit-card")).toBeNull();
    cleanup();

    const other = renderCard({}, { permissions: ["read:tenant_operations"] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("rate-limit-card")).toBeNull();
    expect(other.getList).not.toHaveBeenCalled();
  });
});
