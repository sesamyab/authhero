import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { RecordContextProvider } from "ra-core";
import { IdField, IdValue } from "./IdField";

afterEach(cleanup);

describe("IdField", () => {
  it("shows the ID without a copy button, so a click reaches the row", () => {
    const onRowClick = vi.fn();
    render(
      <RecordContextProvider value={{ id: "abc-123" }}>
        <div onClick={onRowClick}>
          <IdField source="id" />
        </div>
      </RecordContextProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.click(screen.getByText("abc-123"));
    expect(onRowClick).toHaveBeenCalledOnce();
  });
});

describe("IdValue", () => {
  it("copies the ID without triggering a surrounding click handler", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <IdValue value="abc-123" />
      </div>,
    );
    expect(screen.getByText("abc-123").className).toContain("font-mono");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy abc-123" }));
    });
    expect(writeText).toHaveBeenCalledWith("abc-123");
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("shortens a long ID but copies all of it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const long = "a".repeat(30);
    render(<IdValue value={long} maxLength={24} />);
    expect(screen.getByTitle(long).textContent).toBe(`${"a".repeat(24)}…`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Copy ${long}` }));
    });
    expect(writeText).toHaveBeenCalledWith(long);
  });
});
