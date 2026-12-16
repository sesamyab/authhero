import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ListContextProvider, type ListControllerResult } from "ra-core";
import { TableEmpty } from "./TableEmpty";

afterEach(cleanup);

function renderWith(filterValues: Record<string, unknown>) {
  const setFilters = vi.fn();
  render(
    <ListContextProvider
      value={{ filterValues, setFilters } as unknown as ListControllerResult}
    >
      <TableEmpty />
    </ListContextProvider>,
  );
  return setFilters;
}

describe("TableEmpty", () => {
  it("says nothing matched and clears the filters", () => {
    const setFilters = renderWith({ q: "nobody" });
    expect(screen.getByText("No matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(setFilters).toHaveBeenCalledWith({}, []);
  });

  it("says there is nothing yet without a filter", () => {
    renderWith({ q: "" });
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});
