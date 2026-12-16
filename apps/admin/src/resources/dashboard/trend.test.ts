import { describe, expect, it } from "vitest";
import { niceTicks } from "./ActivityChart";
import { periodChange } from "./trend";

const days = (logins: number[]) =>
  logins.map((n, i) => ({ date: `d${i}`, logins: n, signups: 0 }));

describe("periodChange", () => {
  it("compares the last period with the one before", () => {
    expect(periodChange(days([10, 10, 15, 15]), "logins", 2)).toEqual({
      current: 30,
      change: 50,
    });
  });

  it("has no change without a full earlier period or with nothing in it", () => {
    expect(periodChange(days([5, 5, 5]), "logins", 2).change).toBeNull();
    expect(periodChange(days([0, 0, 5, 5]), "logins", 2).change).toBeNull();
  });
});

describe("niceTicks", () => {
  it("steps by 1, 2 or 5 times a power of ten", () => {
    expect(niceTicks(215)).toEqual([0, 50, 100, 150, 200, 250]);
    expect(niceTicks(8)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});
