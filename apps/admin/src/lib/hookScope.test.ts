import { describe, expect, it } from "vitest";
import { hookScope, withoutStaleInheritable } from "./hookScope";

describe("hookScope", () => {
  it.each([
    [undefined, undefined, "local"],
    [undefined, true, "shared"],
    [undefined, false, "local"],
    [null, true, "shared"],
    ["local", true, "local"],
    ["shared", undefined, "shared"],
    ["shared", false, "shared"],
    ["platform", undefined, "platform"],
    ["platform", true, "platform"],
  ])("scope %s with inheritable %s is %s", (scope, inheritable, expected) => {
    expect(hookScope({ scope, metadata: { inheritable } })).toBe(expected);
  });
});

describe("withoutStaleInheritable", () => {
  it("drops the flag once a scope is set, and keeps other metadata", () => {
    expect(
      withoutStaleInheritable({
        scope: "local",
        metadata: { inheritable: true, copy_user_metadata: true },
      }),
    ).toEqual({ scope: "local", metadata: { copy_user_metadata: true } });
  });

  it("leaves a hook without a scope as it is", () => {
    const hook = { scope: undefined, metadata: { inheritable: true } };
    expect(withoutStaleInheritable(hook)).toBe(hook);
  });
});
