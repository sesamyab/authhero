import { describe, it, expect } from "vitest";
import { normalizeVippsPhoneNumber } from "../../src/strategies/vipps";

describe("normalizeVippsPhoneNumber", () => {
  it("adds the leading + to a bare MSISDN", () => {
    expect(normalizeVippsPhoneNumber("4740000000")).toEqual("+4740000000");
  });

  it("leaves a number that is already E.164 untouched", () => {
    expect(normalizeVippsPhoneNumber("+4740000000")).toEqual("+4740000000");
  });

  it("leaves anything that isn't all digits untouched", () => {
    expect(normalizeVippsPhoneNumber("47 40 00 00 00")).toEqual(
      "47 40 00 00 00",
    );
  });
});
