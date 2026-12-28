import { describe, expect, it, vi } from "vitest";
import {
  createManagementRateLimitAdapter,
  managementRateLimitBindings,
  type ManagementApiRateLimits,
} from "../src/rate-limit/management";

const rule = (namespaceId: string, limit = 5) => ({
  limit,
  period: 60 as const,
  namespaceId,
});

describe("managementRateLimitBindings", () => {
  it("makes one binding per tier and group, and none without limits", () => {
    expect(managementRateLimitBindings(undefined)).toEqual([]);
    expect(
      managementRateLimitBindings({
        standard: { read: rule("1010", 600), heavy: rule("1012") },
        "pro-plus": { write: { limit: 20, period: 10, namespaceId: "1020" } },
      }),
    ).toEqual([
      {
        type: "ratelimit",
        name: "RATE_LIMIT_MGMT_STANDARD_READ",
        namespace_id: "1010",
        simple: { limit: 600, period: 60 },
      },
      {
        type: "ratelimit",
        name: "RATE_LIMIT_MGMT_STANDARD_HEAVY",
        namespace_id: "1012",
        simple: { limit: 5, period: 60 },
      },
      {
        type: "ratelimit",
        name: "RATE_LIMIT_MGMT_PRO_PLUS_WRITE",
        namespace_id: "1020",
        simple: { limit: 20, period: 10 },
      },
    ]);
  });

  it.each<[string, unknown, RegExp]>([
    ["a tier name no tenant can have", { "Not:Valid": {} }, /tier name/],
    ["an unknown group", { a: { reads: rule("1") } }, /unknown group "reads"/],
    ["a limit of zero", { a: { read: rule("1", 0) } }, /at least 1/],
    [
      "a period Cloudflare lacks",
      { a: { read: { ...rule("1"), period: 30 } } },
      /10 or 60/,
    ],
    ["a namespaceId with letters", { a: { read: rule("x1") } }, /positive/],
    ["a namespaceId of zero", { a: { read: rule("000") } }, /positive/],
    [
      "a namespaceId used twice, as the counters would be shared",
      { a: { read: rule("1"), write: rule("1") } },
      /used twice/,
    ],
    [
      "a tier name with _, as it would share bindings with the same name with -",
      { a_b: { read: rule("1") } },
      /tier name/,
    ],
  ])("refuses %s", (_what, limits, message) => {
    expect(() =>
      managementRateLimitBindings(limits as ManagementApiRateLimits),
    ).toThrow(message);
  });
});

describe("createManagementRateLimitAdapter", () => {
  const binding = (success: boolean) => ({
    limit: vi.fn(async (_options: { key: string }) => ({ success })),
  });

  it("is undefined when the Worker has no such binding", () => {
    expect(createManagementRateLimitAdapter({})).toBeUndefined();
    expect(
      createManagementRateLimitAdapter({
        RATE_LIMIT_MGMT_STANDARD_READ: "not a binding",
        RATE_LIMIT_PRE_LOGIN: binding(true),
      }),
    ).toBeUndefined();
  });

  it("finds the binding the provisioner made for a tier", async () => {
    const [made] = managementRateLimitBindings({
      "pro-plus": { write: rule("1") },
    });
    const write = binding(false);
    const adapter = createManagementRateLimitAdapter({ [made!.name]: write })!;

    expect(
      await adapter.consume("management-api:pro-plus:write", "acme"),
    ).toEqual({ allowed: false });
    expect(write.limit).toHaveBeenCalledWith({ key: "acme" });
    // No binding for the group, the tier or the scope: not limited.
    for (const scope of [
      "management-api:pro-plus:read",
      "management-api:pro_plus:write",
      "management-api:standard:write",
      "pre-login",
    ] as const) {
      expect(await adapter.consume(scope, "acme")).toEqual({ allowed: true });
    }
    expect(write.limit).toHaveBeenCalledTimes(1);
  });
});
