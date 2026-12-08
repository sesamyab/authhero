// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const { resolveTenantApiBase, getSelectedDomainFromStorage, getConfigValue } =
  vi.hoisted(() => ({
    resolveTenantApiBase: vi.fn(),
    getSelectedDomainFromStorage: vi.fn(),
    getConfigValue: vi.fn(),
  }));

vi.mock("@/dataProvider", () => ({ resolveTenantApiBase }));
vi.mock("@/utils/domainUtils", () => ({ getSelectedDomainFromStorage }));
vi.mock("@/utils/runtimeConfig", () => ({ getConfigValue }));

import { getTokenBaseUrl } from "./login-button";

beforeEach(() => {
  vi.clearAllMocks();
  getConfigValue.mockReturnValue("");
});

describe("getTokenBaseUrl", () => {
  it("uses the tenant API base for the selected domain, without a trailing slash", () => {
    getSelectedDomainFromStorage.mockReturnValue("auth.example.com");
    resolveTenantApiBase.mockReturnValue("https://acme.auth.example.com/");

    expect(getTokenBaseUrl("acme")).toBe("https://acme.auth.example.com");
    expect(resolveTenantApiBase).toHaveBeenCalledWith(
      "acme",
      "auth.example.com",
    );
  });

  it("prefers the configured domain over the stored selection", () => {
    getConfigValue.mockReturnValue("a.example.com");
    getSelectedDomainFromStorage.mockReturnValue("b.example.com");
    resolveTenantApiBase.mockReturnValue("https://a.example.com");

    expect(getTokenBaseUrl("acme")).toBe("https://a.example.com");
    expect(resolveTenantApiBase).toHaveBeenCalledWith("acme", "a.example.com");
  });

  it("passes no domain when none is selected", () => {
    getSelectedDomainFromStorage.mockReturnValue("");
    resolveTenantApiBase.mockReturnValue("https://api.example.com");

    expect(getTokenBaseUrl("acme")).toBe("https://api.example.com");
    expect(resolveTenantApiBase).toHaveBeenCalledWith("acme", undefined);
  });

  it("returns null when no API base can be resolved", () => {
    getSelectedDomainFromStorage.mockReturnValue("");
    resolveTenantApiBase.mockReturnValue("");

    expect(getTokenBaseUrl("acme")).toBeNull();
  });
});
