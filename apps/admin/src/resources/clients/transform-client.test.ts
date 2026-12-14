import { describe, expect, it } from "vitest";
import { transformClient } from "./edit";

describe("transformClient", () => {
  it("drops the removed universal_login_version", () => {
    for (const version of ["", "1", "2"]) {
      const out = transformClient({
        client_metadata: { universal_login_version: version, foo: "bar" },
      });
      expect(out.client_metadata).toEqual({ foo: "bar" });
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
