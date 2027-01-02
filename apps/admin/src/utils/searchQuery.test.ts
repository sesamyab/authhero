import { describe, expect, it } from "vitest";
import { toSearchQuery } from "./searchQuery";

describe("toSearchQuery", () => {
  it.each([
    ["Anna (Work)", 'Anna "(Work)"'],
    ["(Work) Anna", '"(Work)" Anna'],
    ["Tom Smith (Sales)", 'Tom Smith "(Sales)"'],
    ["n0@example.com (Work)", 'n0@example.com "(Work)"'],
    ["Anna  (Work)", 'Anna "(Work)"'],
    ["(Work)", '"(Work)"'],
    ["(Tom Sales)", '"(Tom" Sales)'],
    ["-jane", '"-jane"'],
    [' -a\\"b ', '"-a\\\\\\"b"'],
  ])("quotes the words that would be refused in %j", (text, expected) => {
    expect(toSearchQuery(text)).toBe(expected);
  });

  it.each([
    "jane",
    "Bo - Jane",
    "jane@example.com",
    'name:"Anna (Work)"',
    '"Anna (Work)"',
    "name:(a OR b)",
    "(a) OR (b)",
    "(a) or (b)",
    "NOT jane",
    "email:a@example.com -jane",
  ])("sends %j unchanged", (text) => {
    expect(toSearchQuery(text)).toBe(text);
  });

  it("sends nothing for an empty box", () => {
    expect(toSearchQuery("")).toBeUndefined();
    expect(toSearchQuery(undefined)).toBeUndefined();
  });
});
