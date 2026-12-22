import { describe, expect, it } from "vitest";
import { BUILTIN_STRATEGIES } from "../../src/strategies";
import { isCustomNonLoginStrategy } from "../../src/strategies/custom-strategy";

describe("isCustomNonLoginStrategy", () => {
  it("never accepts a strategy with a built-in handler", () => {
    for (const strategy of Object.keys(BUILTIN_STRATEGIES)) {
      expect(isCustomNonLoginStrategy(strategy), strategy).toBe(false);
      expect(isCustomNonLoginStrategy(strategy.toUpperCase())).toBe(false);
    }
  });

  it("accepts a custom strategy until a handler is registered for it", () => {
    expect(isCustomNonLoginStrategy("crm")).toBe(true);
    expect(isCustomNonLoginStrategy("crm", { other: {} })).toBe(true);
    expect(isCustomNonLoginStrategy("Crm", { crm: {} })).toBe(false);
  });

  it.each(["", "  ", "oidc|acme", "external"])("refuses %j", (strategy) => {
    expect(isCustomNonLoginStrategy(strategy)).toBe(false);
  });

  it("accepts a name that Object.prototype also has", () => {
    expect(isCustomNonLoginStrategy("constructor", {})).toBe(true);
  });
});
