import { afterEach, describe, expect, it, vi } from "vitest";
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
import { EmailProvidersEdit } from "./edit";

// Uses a react-router copy the test router does not provide; not under test.
vi.mock("@/components/admin/cancel-button", () => ({
  CancelButton: () => null,
}));

// The Edit page chrome reads these at import and render time; jsdom does not
// provide them here.
vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    },
  });
  globalThis.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof globalThis.matchMedia;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver;
});

afterEach(cleanup);

function renderEdit(record: Record<string, unknown>) {
  const update = vi.fn(
    (_resource: string, params: { data: Record<string, unknown> }) =>
      Promise.resolve({ data: { ...params.data, id: "email-providers" } }),
  );
  const dataProvider = testDataProvider({
    getOne: () =>
      Promise.resolve({ data: { id: "email-providers", ...record } }) as never,
    getList: () => Promise.resolve({ data: [], total: 0 }),
    update: update as never,
  });
  render(
    <TestMemoryRouter initialEntries={["/email-providers/email-providers"]}>
      <CoreAdminContext dataProvider={dataProvider}>
        <ResourceContextProvider value="email-providers">
          <Routes>
            <Route
              path="/email-providers/:id"
              element={<EmailProvidersEdit />}
            />
          </Routes>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return { update };
}

async function save() {
  fireEvent.click(await screen.findByRole("button", { name: /save/i }));
}

describe("EmailProvidersEdit", () => {
  it("shows the Cloudflare help text and saves no credentials", async () => {
    const { update } = renderEdit({
      name: "cloudflare",
      enabled: true,
      credentials: {},
      scope: "shared",
      override: "fields",
      enforce: false,
    });

    expect(await screen.findByText(/Cloudflare Email Service/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Default From address"), {
      target: { value: "noreply@example.com" },
    });
    await save();

    await waitFor(() => expect(update).toHaveBeenCalled());
    const data = update.mock.calls[0]![1].data;
    expect(data).toMatchObject({
      name: "cloudflare",
      enabled: true,
      credentials: {},
      default_from_address: "noreply@example.com",
      scope: "shared",
      override: "fields",
      enforce: false,
    });
  });

  it("shows and keeps a stored provider name that is not listed", async () => {
    const { update } = renderEdit({
      name: "sendgrid",
      enabled: true,
      credentials: { api_key: "SG.123" },
      default_from_address: "noreply@example.com",
    });

    expect(
      (await screen.findAllByText("sendgrid (not built in)")).length,
    ).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Default From address"), {
      target: { value: "hello@example.com" },
    });
    await save();

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]![1].data).toMatchObject({
      name: "sendgrid",
      credentials: { api_key: "SG.123" },
      default_from_address: "hello@example.com",
    });
  });
});
