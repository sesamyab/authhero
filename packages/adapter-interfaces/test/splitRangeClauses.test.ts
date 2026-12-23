import { describe, expect, it } from "vitest";
import { escapeLuceneValue, splitRangeClauses } from "../src";

describe("splitRangeClauses", () => {
  it("splits the position off and leaves the caller's own query", () => {
    expect(splitRangeClauses('name:foo AND id:>"abc"', "id")).toEqual({
      ranges: [{ operator: ">", value: "abc" }],
      rest: "name:foo",
    });
    expect(splitRangeClauses("id:<abc", "id")).toEqual({
      ranges: [{ operator: "<", value: "abc" }],
      rest: "",
    });
  });

  it.each([
    ["foo AND bar AND id:>c", "foo AND bar"],
    ["foo  AND bar AND id:>c", "foo  AND bar"],
    ["foo bar  AND id:>c", "foo bar "],
    ["id:>c AND foo AND bar", "foo AND bar"],
    ["foo AND id:>c AND bar", "foo AND bar"],
    ["foo id:>c bar", "foo bar"],
    ["id:>a AND foo AND id:<c", "foo"],
    ["id:>a AND id:<c", ""],
    ["id:>a AND id:<c AND foo", "foo"],
    ['"a AND id:>b" AND id:>c', '"a AND id:>b"'],
  ])("cuts only the position out of %j", (query, rest) => {
    expect(splitRangeClauses(query, "id").rest).toBe(rest);
  });

  it("reverses the escaping of the value", () => {
    const value = 'a "b" \\ c OR d';
    expect(
      splitRangeClauses(`id:>${escapeLuceneValue(value)}`, "id").ranges,
    ).toEqual([{ operator: ">", value }]);
  });

  it.each([
    "foo  AND bar",
    "id:abc",
    "id:>=abc",
    "client_id:>abc",
    "name:foo OR id:>abc",
    "",
  ])("returns %j as given", (query) => {
    expect(splitRangeClauses(query, "id")).toEqual({ ranges: [], rest: query });
  });
});
