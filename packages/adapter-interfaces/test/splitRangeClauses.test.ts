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
