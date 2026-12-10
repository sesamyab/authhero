import { describe, expect, it, vi } from "vitest";
import {
  resolveLoginRoutePrefix,
  warnClassicLoginUsed,
} from "../../src/helpers/login-version";

describe("resolveLoginRoutePrefix", () => {
  it.each([
    [undefined, undefined, "/u2"],
    [undefined, "1", "/u"],
    [undefined, "2", "/u2"],
    ["2", undefined, "/u2"],
    ["2", "1", "/u2"],
    ["1", "2", "/u"],
    ["3", "2", "/u2"],
    ["3", undefined, "/u2"],
    ["3", "1", "/u"],
  ] as const)(
    "client override %s with tenant flag %s → %s",
    (clientVersion, tenantVersion, expected) => {
      expect(
        resolveLoginRoutePrefix({
          client_metadata: clientVersion
            ? { universal_login_version: clientVersion }
            : {},
          tenant: {
            flags: tenantVersion
              ? { universal_login_version: tenantVersion }
              : {},
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("warnClassicLoginUsed", () => {
  it("warns once per tenant", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      warnClassicLoginUsed("warn-tenant-a");
      warnClassicLoginUsed("warn-tenant-a");
      warnClassicLoginUsed("warn-tenant-b");
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0]?.[0]).toContain("warn-tenant-a");
    } finally {
      warn.mockRestore();
    }
  });
});
