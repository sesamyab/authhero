import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatDate,
  formatDateTime,
  formatExact,
  formatRelative,
  parseDate,
} from "./dates";

const at = new Date("2026-12-15T09:32:37.449Z");

describe("parseDate", () => {
  it("accepts ISO strings, epoch ms and Dates", () => {
    expect(parseDate("2026-12-15T09:32:37.449Z")?.getTime()).toBe(at.getTime());
    expect(parseDate(at.getTime())?.getTime()).toBe(at.getTime());
    expect(parseDate(at)).toBe(at);
  });

  it("returns null for missing or invalid values", () => {
    expect(parseDate(undefined)).toBeNull();
    expect(parseDate(null)).toBeNull();
    expect(parseDate("")).toBeNull();
    expect(parseDate("not a date")).toBeNull();
    expect(parseDate({})).toBeNull();
  });
});

describe("formatting", () => {
  it("formats a short date and time, without the raw ISO string", () => {
    const text = formatDateTime(at, "en-GB");
    expect(text).toMatch(/15 Dec 2026/);
    expect(text).not.toContain("T09:32");
    expect(formatDate(at, "en-GB")).toBe("15 Dec 2026");
  });

  it("gives the exact moment, including UTC, for the tooltip", () => {
    expect(formatExact(at, "en-GB")).toContain("2026-12-15T09:32:37.449Z");
  });
});

describe("formatRelative", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(at);
  });
  afterEach(() => vi.useRealTimers());

  it("is relative within a week", () => {
    expect(formatRelative(new Date(at.getTime() - 20 * 1000), at)).toBe(
      "just now",
    );
    expect(formatRelative(new Date(at.getTime() - 5 * 60 * 1000), at)).toBe(
      "5 minutes ago",
    );
    expect(
      formatRelative(new Date(at.getTime() + 3 * 24 * 3600 * 1000), at),
    ).toBe("in 3 days");
  });

  it("is the date beyond a week", () => {
    const old = new Date("2026-10-01T12:00:00Z");
    expect(formatRelative(old, at, "en-GB")).toBe(formatDateTime(old, "en-GB"));
  });
});
