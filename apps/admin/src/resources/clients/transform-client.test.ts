import { describe, expect, it } from "vitest";
import { transformClient } from "./edit";

describe("transformClient", () => {
  it("drops universal_login_version when set to inherit", () => {
    const out = transformClient({
      client_metadata: { universal_login_version: "", foo: "bar" },
    });
    expect(out.client_metadata).toEqual({ foo: "bar" });
  });

  it("keeps an explicit universal_login_version", () => {
    for (const version of ["1", "2"]) {
      const out = transformClient({
        client_metadata: { universal_login_version: version },
      });
      expect(out.client_metadata).toEqual({ universal_login_version: version });
    }
  });

  it("leaves out an empty client_secret so the stored one is kept", () => {
    for (const value of [undefined, null, "", "  "]) {
      const out = transformClient({ name: "app", client_secret: value });
      expect(out).not.toHaveProperty("client_secret");
      expect(out.name).toBe("app");
    }
  });

  it("sends a client_secret that was entered", () => {
    const out = transformClient({ client_secret: "new-secret" });
    expect(out.client_secret).toBe("new-secret");
  });
});
