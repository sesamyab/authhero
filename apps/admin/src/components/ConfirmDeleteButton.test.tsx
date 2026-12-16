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
  RecordContextProvider,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { installDomPolyfills } from "@/test/helpers";
import { ConfirmDeleteButton } from "./ConfirmDeleteButton";

afterEach(cleanup);
beforeAll(installDomPolyfills);

function renderButton(deleteFn: ReturnType<typeof vi.fn>) {
  const dataProvider = testDataProvider({
    // @ts-expect-error partial provider for the call this button makes
    delete: deleteFn,
  });
  return render(
    <TestMemoryRouter>
      <CoreAdminContext dataProvider={dataProvider}>
        <ResourceContextProvider value="roles">
          <RecordContextProvider value={{ id: "rol_1", name: "editor" }}>
            <ConfirmDeleteButton redirect={false} />
          </RecordContextProvider>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
}

describe("ConfirmDeleteButton", () => {
  it("does not delete when the dialog is cancelled", async () => {
    const deleteFn = vi.fn(() => Promise.resolve({ data: { id: "rol_1" } }));
    renderButton(deleteFn);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it("deletes the record once confirmed", async () => {
    const deleteFn = vi.fn(() => Promise.resolve({ data: { id: "rol_1" } }));
    renderButton(deleteFn);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Delete",
    )!;
    fireEvent.click(confirm);

    await waitFor(() => expect(deleteFn).toHaveBeenCalledTimes(1));
    expect(deleteFn).toHaveBeenCalledWith(
      "roles",
      expect.objectContaining({ id: "rol_1" }),
    );
  });
});
