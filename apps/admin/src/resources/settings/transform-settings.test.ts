import { describe, expect, it } from "vitest";
import { transformSettings } from "./edit";

describe("transformSettings", () => {
  it("drops the removed universal_login_version flag", () => {
    expect(
      transformSettings({
        flags: { universal_login_version: "1", enable_sso: true },
      }),
    ).toEqual({ flags: { enable_sso: true } });
  });
});
