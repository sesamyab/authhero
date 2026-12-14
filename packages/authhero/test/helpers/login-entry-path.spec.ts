import { describe, expect, it } from "vitest";
import { resolveLoginEntryPath } from "../../src/helpers/login-entry-path";

describe("resolveLoginEntryPath", () => {
  const client = (strategy: string) => ({
    tenant: { id: "tenantId" },
    connections: [{ strategy }],
  });
  const data = (identifier_first?: boolean) => ({
    promptSettings: {
      get: async () => ({
        webauthn_platform_first_factor: false,
        ...(identifier_first === undefined ? {} : { identifier_first }),
      }),
    } as any,
  });

  it("defaults to the identifier screen", async () => {
    expect(await resolveLoginEntryPath(data(), client("auth2"))).toBe(
      "/u2/login/identifier",
    );
  });

  it("uses the combined login screen when identifier_first is off and the client has a password connection", async () => {
    expect(await resolveLoginEntryPath(data(false), client("auth2"))).toBe(
      "/u2/login",
    );
    expect(await resolveLoginEntryPath(data(false), client("email"))).toBe(
      "/u2/login/identifier",
    );
  });

  it("falls back to the identifier screen when the prompt settings can't be read", async () => {
    const failing = {
      promptSettings: {
        get: async () => {
          throw new Error("boom");
        },
      } as any,
    };
    expect(await resolveLoginEntryPath(failing, client("auth2"))).toBe(
      "/u2/login/identifier",
    );
  });
});
