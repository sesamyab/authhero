import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { IdValue } from "./IdField";

afterEach(cleanup);

describe("IdValue", () => {
  it("copies the ID without triggering the row's click", async () => {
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
