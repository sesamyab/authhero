import { afterEach, beforeAll, expect, it, vi } from "vitest";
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
import { installDomPolyfills } from "@/test/helpers";
import { ConnectionCreate } from "./create";

vi.mock("@/components/admin/cancel-button", () => ({
  CancelButton: () => null,
}));

beforeAll(installDomPolyfills);
afterEach(cleanup);

function renderCreate() {
  const create = vi.fn(async (_resource, { data }) => ({
    data: { ...data, id: "con_new" },
  }));
  render(
    <TestMemoryRouter initialEntries={["/connections/create"]}>
      <CoreAdminContext dataProvider={testDataProvider({ create })}>
        <ResourceContextProvider value="connections">
          <ConnectionCreate />
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText(/name/i), {
    target: { value: "example" },
  });
  return create;
}

async function selectStrategy(name: string) {
  fireEvent.click(screen.getByRole("combobox"));
  const list = await screen.findByRole("listbox");
  fireEvent.click(within(list).getByText(name));
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
}

it("submits only the entered strategy for Custom", async () => {
  const create = renderCreate();
  await selectStrategy("Custom");
  fireEvent.change(screen.getByLabelText(/Custom strategy/), {
    target: { value: " Example-v2 " },
  });
  save();
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][0]).toBe("connections");
  expect(create.mock.calls[0][1].data).toEqual({
    name: "example",
    strategy: "Example-v2",
  });
}, 15_000);

it.each(["", "   "])("rejects a blank custom strategy %j", async (value) => {
  const create = renderCreate();
  await selectStrategy("Custom");
  fireEvent.change(screen.getByLabelText(/Custom strategy/), {
    target: { value },
  });
  save();
  expect(await screen.findByText(/required/i)).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});

it("discards custom input when switching to Google Workspace and keeps its options", async () => {
  const create = renderCreate();
  await selectStrategy("Custom");
  fireEvent.change(screen.getByLabelText(/Custom strategy/), {
    target: { value: "unused" },
  });
  await selectStrategy("Google Workspace");
  expect(screen.queryByLabelText(/Custom strategy/)).toBeNull();
  fireEvent.change(screen.getByLabelText(/Google Workspace domain/), {
    target: { value: "example.org" },
  });
  save();
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(create.mock.calls[0][1].data).toEqual({
    name: "example",
    strategy: "google-apps",
    options: { domain: "example.org", map_user_id_to_id: true },
  });
}, 15_000);
