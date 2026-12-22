import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  CoreAdminContext,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { Route, Routes } from "react-router-dom";
import { TenantProvider } from "@/TenantContext";
import { HookEdit } from "./edit";

vi.mock("@/components/admin/cancel-button", () => ({
  CancelButton: () => null,
}));

afterEach(cleanup);
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= () =>
    ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

/** Opens the edit page of a stored hook; returns the update spy. */
function openHook(fields: Record<string, unknown>) {
  const record = {
    id: "h_1",
    hook_id: "h_1",
    trigger_id: "post-user-login",
    url: "https://example.com/hook",
    enabled: true,
    ...fields,
  };
  const update = vi.fn(async (_resource, { data }) => ({
    data: { ...record, ...data },
  }));
  const getOne = vi.fn().mockImplementation(async (resource) => ({
    data:
      resource === "hooks" ? record : { id: "settings", has_children: true },
  }));
  const getConfigSyncStatus = vi.fn().mockResolvedValue({ inherited: {} });
  render(
    <TestMemoryRouter initialEntries={["/hooks/h_1"]}>
      <CoreAdminContext
        dataProvider={testDataProvider({ getOne, update, getConfigSyncStatus })}
      >
        <TenantProvider tenantId="control_plane">
          <Routes>
            <Route
              path="/hooks/:id"
              element={
                <ResourceContextProvider value="hooks">
                  <HookEdit />
                </ResourceContextProvider>
              }
            />
            <Route path="*" element={<div>Saved</div>} />
          </Routes>
        </TenantProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return update;
}

/** The select below the label; the label is not linked to it. */
async function scopeField() {
  const label = await screen.findByText("Who runs it");
  const field = label.closest<HTMLElement>("[role=group]");
  return within(field ?? document.body).getByRole("combobox");
}

async function save(update: ReturnType<typeof openHook>) {
  fireEvent.click(await screen.findByRole("button", { name: /save/i }));
  await waitFor(() => expect(update).toHaveBeenCalled());
  return update.mock.calls[0][1].data;
}

async function choose(name: string) {
  fireEvent.keyDown(await scopeField(), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("who runs a hook", () => {
  it("shows an old inheritable hook as shared, and saving something else keeps it that way", async () => {
    const update = openHook({ metadata: { inheritable: true } });
    expect((await scopeField()).textContent).toContain("Shared with tenants");
    expect(screen.queryByText("Inheritable")).toBeNull();

    fireEvent.change(await screen.findByLabelText(/Webhook URL/), {
      target: { value: "https://example.com/changed" },
    });
    const data = await save(update);

    expect(data.url).toBe("https://example.com/changed");
    expect(data.scope ?? null).toBeNull();
    expect(data.metadata).toEqual({ inheritable: true });
  });

  it("shows a hook with neither setting as only here", async () => {
    openHook({});
    expect((await scopeField()).textContent).toContain("Only here");
  });

  it("goes by the scope when the old flag says something else", async () => {
    openHook({ scope: "local", metadata: { inheritable: true } });
    expect((await scopeField()).textContent).toContain("Only here");
  });

  it("removes the old flag when a scope is chosen", async () => {
    const update = openHook({
      metadata: { inheritable: true, copy_user_metadata: true },
    });
    await choose("Only here");
    const data = await save(update);

    expect(data.scope).toBe("local");
    expect(data.metadata).toEqual({ copy_user_metadata: true });
  });
});
