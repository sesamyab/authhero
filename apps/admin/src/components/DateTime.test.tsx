import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DateTime } from "./DateTime";
import { installDomPolyfills } from "@/test/helpers";

installDomPolyfills();

afterEach(cleanup);

describe("DateTime", () => {
  it("renders a <time> with the ISO value and the same in the tooltip", async () => {
    render(<DateTime value="2026-12-15T09:32:37.449Z" />);
    const time = document.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe("2026-12-15T09:32:37.449Z");
    expect(time.textContent).not.toContain("T09:32");
    fireEvent.focus(time);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "2026-12-15T09:32:37.449Z",
    );
  });

  it("shows the empty text for a missing or invalid date", () => {
    render(<DateTime value={undefined} empty="Never" />);
    expect(screen.getByText("Never")).toBeTruthy();
    cleanup();
    render(<DateTime value="garbage" />);
    expect(screen.getByText("—")).toBeTruthy();
  });
});
