import { describe, expect, it } from "vitest";
import { darkModeChoice } from "./dark-mode";

describe("darkModeChoice", () => {
  it("is off while dark_mode is unset, whatever the toggle", () => {
    expect(darkModeChoice(undefined, undefined)).toBe("off");
    expect(darkModeChoice(null, false)).toBe("off");
    expect(darkModeChoice("", true)).toBe("off");
  });

  it("lets visitors switch unless the toggle is false", () => {
    expect(darkModeChoice("auto", undefined)).toBe("auto");
    expect(darkModeChoice("light", null)).toBe("light");
    expect(darkModeChoice("dark", true)).toBe("dark");
  });

  it("maps a locked scheme to the Always choices", () => {
    expect(darkModeChoice("auto", false)).toBe("always-auto");
    expect(darkModeChoice("dark", false)).toBe("always-dark");
  });

  it("treats locked light (tenants moved to /u2) as off", () => {
    expect(darkModeChoice("light", false)).toBe("off");
  });
});
