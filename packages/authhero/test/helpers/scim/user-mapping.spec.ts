import { describe, it, expect } from "vitest";
import { canonicalizeScimUserResource } from "../../../src/helpers/scim/user-mapping";

describe("canonicalizeScimUserResource", () => {
  it("ignores a __proto__ key in the request body", () => {
    const body: Record<string, unknown> = JSON.parse(
      '{"userName":"bob@example.com","__proto__":{"externalId":"Sub-9"},"name":{"__proto__":{"givenName":"X"}}}',
    );
    const out = canonicalizeScimUserResource(body);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(out.externalId).toBeUndefined();
    expect(out.userName).toBe("bob@example.com");
    expect(out.name).toEqual({});
  });
});
