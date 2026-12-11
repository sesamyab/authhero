import { describe, it, expect } from "vitest";
import { User } from "@authhero/adapter-interfaces";
import {
  CompiledScimMapping,
  SCIM_ENTERPRISE_USER_URN,
  assertMappedFilterSupported,
  compileScimMapping,
  mappedFilterAttributes,
  mappedPatchToUser,
  mappedResourceToUser,
  mappedUserAttributes,
  userNameField,
  validateScimMapping,
} from "../../../src/helpers/scim/mapping";
import { DEFAULT_SCIM_MAPPING } from "../../../src/helpers/scim/default-mapping";
import { applyScimPatch } from "../../../src/helpers/scim/patch";
import {
  evaluateScimFilter,
  parseScimFilter,
} from "../../../src/helpers/scim/filter";
import { ScimError } from "../../../src/helpers/scim/responses";

const ENT = SCIM_ENTERPRISE_USER_URN;

const CUSTOM = [
  { scim: "userName", auth0: "username" },
  { scim: 'emails[type eq "work"].value', auth0: "email" },
  { scim: "name.givenName", auth0: "given_name" },
  { scim: "name.familyName", auth0: "family_name" },
  { scim: "title", auth0: "app_metadata.title" },
  { scim: `${ENT}:department`, auth0: "app_metadata.org.department" },
  { scim: `${ENT}:manager.value`, auth0: "app_metadata.org.manager" },
  { scim: "roles", auth0: "app_metadata.roles" },
  { scim: "preferredLanguage", auth0: "user_metadata.language" },
  { scim: "active", auth0: "blocked" },
];

function compiled(mapping = CUSTOM): CompiledScimMapping {
  const result = compileScimMapping(mapping);
  if (!result) throw new Error("expected a custom mapping");
  return result;
}

function user(overrides: Partial<User> = {}): User {
  return {
    user_id: "oidc|1",
    tenant_id: "t",
    provider: "oidc",
    connection: "okta",
    is_social: false,
    email_verified: true,
    login_count: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("validateScimMapping", () => {
  it("accepts the default mapping, an empty one and Auth0-style custom ones", () => {
    expect(validateScimMapping([])).toBeNull();
    expect(validateScimMapping(DEFAULT_SCIM_MAPPING)).toBeNull();
    expect(validateScimMapping(CUSTOM)).toBeNull();
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "phoneNumbers[primary eq true].value", auth0: "phone_number" },
        {
          scim: 'addresses[type eq "work"].locality',
          auth0: "app_metadata.city",
        },
        { scim: "nickName", auth0: "nickname" },
        { scim: 'photos[type eq "photo"].value', auth0: "picture" },
        { scim: "externalId", auth0: "app_metadata.external_id" },
        { scim: `${ENT}:employeeNumber`, auth0: "app_metadata.employee_id" },
      ]),
    ).toBeNull();
  });

  it.each([
    ["user_id"],
    ["tenant_id"],
    ["provider"],
    ["connection"],
    ["is_social"],
    ["linked_to"],
    ["password"],
    ["email_verified"],
    ["identities"],
    ["app_metadata"],
    ["user_metadata"],
    ["created_at"],
  ])("refuses the identity or internal field %s as a target", (target) => {
    const problem = validateScimMapping([
      { scim: "userName", auth0: "email" },
      { scim: "displayName", auth0: target },
    ]);
    expect(problem).not.toBeNull();
    expect(problem!.property).toBe("mapping[1].auth0");
  });

  it.each([
    ["app_metadata.__proto__"],
    ["app_metadata.constructor.polluted"],
    ["user_metadata.a.prototype"],
    ["app_metadata.a b"],
    ["app_metadata.a..b"],
    ["app_metadata.a.b.c.d.e.f"],
  ])("refuses the unsafe metadata path %s", (target) => {
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "title", auth0: target },
      ]),
    ).not.toBeNull();
  });

  it.each([
    ["id"],
    ["meta"],
    ["password"],
    ["groups"],
    ["schemas"],
    ["unknownAttribute"],
    ["name.unknown"],
    ["emails.value"],
    ['emails[type eq "work"].unknown'],
    ['userName[type eq "x"].value'],
    ["urn:example:custom:2.0:User:thing"],
    [`${ENT}:unknown`],
  ])("refuses the SCIM path %s", (scim) => {
    const problem = validateScimMapping([
      { scim: "userName", auth0: "email" },
      { scim, auth0: "app_metadata.x" },
    ]);
    expect(problem).not.toBeNull();
    expect(problem!.property).toBe("mapping[1].scim");
  });

  it("requires userName, keeps active on blocked and maps each SCIM attribute once", () => {
    expect(
      validateScimMapping([{ scim: "displayName", auth0: "name" }])?.message,
    ).toMatch(/userName/);
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "active", auth0: "app_metadata.active" },
      ])?.message,
    ).toMatch(/active/);
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "title", auth0: "blocked" },
      ])?.message,
    ).toMatch(/blocked/);
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "Username", auth0: "username" },
      ])?.property,
    ).toBe("mapping[1].scim");
  });

  it("only lets whole complex or multi-valued attributes into metadata", () => {
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "name", auth0: "name" },
      ])?.property,
    ).toBe("mapping[1].auth0");
    expect(
      validateScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "name", auth0: "app_metadata.scim_name" },
      ]),
    ).toBeNull();
  });
});

describe("compileScimMapping", () => {
  it("uses the built-in behaviour for no mapping and for the default", () => {
    expect(compileScimMapping(undefined)).toBeNull();
    expect(compileScimMapping([])).toBeNull();
    expect(compileScimMapping([...DEFAULT_SCIM_MAPPING].reverse())).toBeNull();
  });

  it("refuses a stored mapping that does not validate", () => {
    expect(() =>
      compileScimMapping([
        { scim: "userName", auth0: "email" },
        { scim: "title", auth0: "user_id" },
      ]),
    ).toThrow(ScimError);
  });
});

describe("custom mapping, SCIM → user", () => {
  const resource = {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User", ENT],
    userName: "alice",
    externalId: "ext-1",
    name: { givenName: "Alice", familyName: "Smith" },
    emails: [
      { value: "alice@home.example", type: "home", primary: true },
      { value: "alice@work.example", type: "work" },
    ],
    title: "Engineer",
    roles: [{ value: "admin" }],
    preferredLanguage: "sv",
    nickName: "unmapped and ignored",
    [ENT]: { department: "R&D", manager: { value: "boss-1" } },
    active: false,
  };

  it("writes mapped attributes to their fields and ignores the rest", () => {
    const write = mappedResourceToUser(compiled(), resource);
    expect(write).toEqual({
      fields: {
        username: "alice",
        email: "alice@work.example",
        given_name: "Alice",
        family_name: "Smith",
        blocked: true,
        app_metadata: {
          title: "Engineer",
          org: { department: "R&D", manager: "boss-1" },
          roles: [{ value: "admin" }],
        },
        user_metadata: { language: "sv" },
      },
      externalId: "ext-1",
      userName: "alice",
    });
  });

  it("merges into existing metadata instead of replacing it", () => {
    const write = mappedResourceToUser(
      compiled(),
      { userName: "alice", title: "Lead" },
      user({ app_metadata: { plan: "pro", title: "Engineer" } }),
    );
    expect(write.fields.app_metadata).toEqual({ plan: "pro", title: "Lead" });
  });

  it("reads back what it wrote", () => {
    const write = mappedResourceToUser(compiled(), resource);
    const stored = user({ ...write.fields });
    const attributes = mappedUserAttributes(compiled(), stored, "ext-1");
    expect(attributes).toEqual({
      externalId: "ext-1",
      userName: "alice",
      emails: [{ type: "work", value: "alice@work.example" }],
      name: { givenName: "Alice", familyName: "Smith" },
      title: "Engineer",
      [ENT]: { department: "R&D", manager: { value: "boss-1" } },
      roles: [{ value: "admin" }],
      preferredLanguage: "sv",
      active: false,
    });
  });

  it("parses the string booleans some identity providers send for active", () => {
    expect(
      mappedResourceToUser(compiled(), { userName: "a", active: "False" })
        .fields.blocked,
    ).toBe(true);
    expect(() =>
      mappedResourceToUser(compiled(), { userName: "a", active: "maybe" }),
    ).toThrow(ScimError);
  });

  it("refuses values that do not fit the field", () => {
    expect(() =>
      mappedResourceToUser(compiled(), { userName: "a@b.example" }),
    ).toThrow(/username/);
    expect(() =>
      mappedResourceToUser(compiled(), {
        userName: "a",
        emails: [{ type: "work", value: "not-an-address" }],
      }),
    ).toThrow(/email address/);
    expect(() =>
      mappedResourceToUser(compiled(), {
        userName: "a",
        name: { givenName: 42 },
      }),
    ).toThrow(/string/);
  });

  it("keeps the default userName rule when userName is mapped to email", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "email" },
      { scim: "title", auth0: "app_metadata.title" },
    ]);
    expect(mappedResourceToUser(mapping, { userName: "bob" }).fields).toEqual({
      username: "bob",
    });
    expect(
      mappedUserAttributes(mapping, user({ username: "bob" }), undefined)
        .userName,
    ).toBe("bob");
    expect(userNameField(mapping)).toBe("email");
  });

  it("lets the later entry win when two attributes fill one field", () => {
    const write = mappedResourceToUser(
      compiled([
        { scim: "userName", auth0: "email" },
        { scim: "emails[primary eq true].value", auth0: "email" },
      ]),
      {
        userName: "login@example.com",
        emails: [{ value: "primary@example.com" }],
      },
    );
    // No email is flagged primary: the first one is.
    expect(write.fields.email).toBe("primary@example.com");
    expect(write.userName).toBe("primary@example.com");
  });
});

describe("custom mapping, PATCH", () => {
  const current = user({
    username: "alice",
    email: "alice@work.example",
    given_name: "Alice",
    family_name: "Smith",
    app_metadata: {
      plan: "pro",
      title: "Engineer",
      org: { department: "R&D" },
    },
  });

  function patch(operations: { op: string; path?: string; value?: unknown }[]) {
    const mapping = compiled();
    const before = mappedUserAttributes(mapping, current, "ext-1");
    const after = applyScimPatch(before, operations);
    return mappedPatchToUser(mapping, before, after, current);
  }

  it("writes only what the operations changed", () => {
    expect(
      patch([{ op: "replace", path: "active", value: false }]).fields,
    ).toEqual({ blocked: true });
    expect(
      patch([{ op: "replace", path: "name.givenName", value: "Ally" }]).fields,
    ).toEqual({ given_name: "Ally" });
  });

  it("applies URN-qualified extension paths, with or without a path", () => {
    expect(
      patch([{ op: "replace", path: `${ENT}:department`, value: "Sales" }])
        .fields.app_metadata,
    ).toEqual({
      plan: "pro",
      title: "Engineer",
      org: { department: "Sales" },
    });
    expect(
      patch([{ op: "replace", value: { [`${ENT}:manager.value`]: "boss-2" } }])
        .fields.app_metadata,
    ).toEqual({
      plan: "pro",
      title: "Engineer",
      org: { department: "R&D", manager: "boss-2" },
    });
  });

  it("clears a field whose attribute was removed", () => {
    expect(patch([{ op: "remove", path: "title" }]).fields).toEqual({
      app_metadata: { plan: "pro", org: { department: "R&D" } },
    });
    expect(patch([{ op: "remove", path: "name.familyName" }]).fields).toEqual({
      family_name: "",
    });
  });

  it("never removes the user's email or username", () => {
    expect(() =>
      patch([{ op: "remove", path: 'emails[type eq "work"]' }]),
    ).toThrow(/cannot be removed/);
  });

  it("ignores removing active instead of unblocking", () => {
    expect(patch([{ op: "remove", path: "active" }]).fields).toEqual({});
  });
});

describe("custom mapping, filters", () => {
  it("exposes mapped attributes and refuses unmapped ones", () => {
    const mapping = compiled();
    const attributes = mappedFilterAttributes(
      mapping,
      mappedUserAttributes(
        mapping,
        user({
          username: "alice",
          email: "alice@work.example",
          app_metadata: { org: { department: "R&D" } },
        }),
        "ext-1",
      ),
    );
    expect(attributes).toMatchObject({
      userName: "alice",
      externalId: "ext-1",
      active: true,
      "emails.value": ["alice@work.example"],
      [`${ENT}:department`]: "R&D",
    });

    expect(() =>
      assertMappedFilterSupported(
        mapping,
        parseScimFilter(`userName eq "a" and ${ENT}:department eq "R&D"`),
      ),
    ).not.toThrow();
    expect(() =>
      assertMappedFilterSupported(
        mapping,
        parseScimFilter('displayName eq "Alice"'),
      ),
    ).toThrow(/not in this connection's attribute mapping/);
  });
});

describe("review follow-ups", () => {
  it("takes userName from the stored metadata value, not the sent one", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "app_metadata.login" },
      { scim: "displayName", auth0: "app_metadata.login" },
    ]);
    expect(
      mappedResourceToUser(mapping, {
        userName: "fresh",
        displayName: "taken",
      }).userName,
    ).toBe("taken");
    // An empty effective value is no userName at all (the route answers
    // "userName is required").
    expect(
      mappedResourceToUser(mapping, { userName: "fresh", displayName: "" })
        .userName,
    ).toBeUndefined();
  });

  it("matches any exposed element of a multi-valued attribute in a filter", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "username" },
      { scim: 'emails[type eq "work"].value', auth0: "email" },
      {
        scim: 'emails[type eq "home"].value',
        auth0: "app_metadata.home_email",
      },
    ]);
    const attributes = mappedFilterAttributes(
      mapping,
      mappedUserAttributes(
        mapping,
        user({
          username: "alice",
          email: "alice@work.example",
          app_metadata: { home_email: "alice@home.example" },
        }),
        undefined,
      ),
    );
    for (const address of ["alice@work.example", "alice@home.example"]) {
      expect(
        evaluateScimFilter(
          parseScimFilter(`emails.value eq "${address}"`),
          attributes,
        ),
      ).toBe(true);
    }
    expect(
      evaluateScimFilter(
        parseScimFilter('emails.value eq "someone@else.example"'),
        attributes,
      ),
    ).toBe(false);
  });

  it("replaces an extension attribute whatever the case of its name", () => {
    const mapping = compiled();
    const current = user({
      username: "alice",
      email: "alice@work.example",
      app_metadata: { org: { department: "R&D" } },
    });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [
      { op: "replace", path: `${ENT}:Department`, value: "Sales" },
    ]);
    expect(after[ENT]).toEqual({ department: "Sales" });
    expect(
      mappedPatchToUser(mapping, before, after, current).fields.app_metadata,
    ).toEqual({ org: { department: "Sales" } });
  });
});

describe("second review follow-ups", () => {
  it("does not treat repeated default entries as the default mapping", () => {
    const repeated = DEFAULT_SCIM_MAPPING.map(() => DEFAULT_SCIM_MAPPING[0]!);
    expect(() => compileScimMapping(repeated)).toThrow(ScimError);
    // A reordered default is still the default.
    expect(compileScimMapping([...DEFAULT_SCIM_MAPPING].reverse())).toBeNull();
  });

  it("leaves unrelated metadata alone when clearing under a missing parent", () => {
    const mapping = compiled();
    const current = user({
      username: "alice",
      app_metadata: { department: "keep" },
    });
    const write = mappedResourceToUser(
      mapping,
      { userName: "alice", [ENT]: { department: null } },
      current,
    );
    expect(write.fields.app_metadata).toEqual({ department: "keep" });
  });

  it("refuses to remove or retype a userName stored in metadata", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "app_metadata.login" },
      { scim: "title", auth0: "app_metadata.title" },
    ]);
    const current = user({ app_metadata: { login: "alice" } });
    const before = mappedUserAttributes(mapping, current, undefined);
    const removed = applyScimPatch(before, [
      { op: "remove", path: "userName" },
    ]);
    expect(() => mappedPatchToUser(mapping, before, removed, current)).toThrow(
      expect.objectContaining({ scimType: "mutability" }),
    );
    expect(() =>
      mappedResourceToUser(mapping, { userName: 42 }, current),
    ).toThrow(expect.objectContaining({ scimType: "invalidValue" }));
    // Users stored without a login can still be changed otherwise.
    const legacy = user({ app_metadata: {} });
    const legacyBefore = mappedUserAttributes(mapping, legacy, undefined);
    const titled = applyScimPatch(legacyBefore, [
      { op: "add", path: "title", value: "Boss" },
    ]);
    expect(
      mappedPatchToUser(mapping, legacyBefore, titled, legacy).fields
        .app_metadata,
    ).toEqual({ title: "Boss" });
  });

  it("keeps a shared field when another attribute still supplies it", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "username" },
      { scim: "displayName", auth0: "name" },
      { scim: "title", auth0: "name" },
    ]);
    const current = user({ username: "alice", name: "Alice A" });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [{ op: "remove", path: "title" }]);
    expect(
      mappedPatchToUser(mapping, before, after, current).fields.name,
    ).not.toBe("");
    const both = applyScimPatch(after, [{ op: "remove", path: "displayName" }]);
    expect(mappedPatchToUser(mapping, before, both, current).fields.name).toBe(
      "",
    );
  });
});

describe("effective userName", () => {
  it("is what a read exposes after the write", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "email" },
      { scim: "title", auth0: "app_metadata.title" },
    ]);
    // Stored as username, but the existing email is still the userName.
    const current = user({ email: "alice@example.com" });
    const write = mappedResourceToUser(mapping, { userName: "bob" }, current);
    expect(write.fields).toEqual({ username: "bob" });
    expect(write.userName).toBe("alice@example.com");
  });

  it("refuses a write that clears a userName mapped to a clearable field", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "nickname" },
      { scim: "title", auth0: "app_metadata.title" },
    ]);
    const current = user({ nickname: "alice" });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [{ op: "remove", path: "userName" }]);
    expect(() => mappedPatchToUser(mapping, before, after, current)).toThrow(
      expect.objectContaining({ scimType: "mutability" }),
    );
    expect(() =>
      mappedResourceToUser(mapping, { userName: null }, current),
    ).toThrow(expect.objectContaining({ scimType: "mutability" }));
  });
});

describe("aliases of one field in a PATCH", () => {
  it("keeps an explicit write when another alias is removed", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "username" },
      { scim: "displayName", auth0: "name" },
      { scim: "nickName", auth0: "name" },
      { scim: "title", auth0: "name" },
    ]);
    const current = user({ username: "alice", name: "Alice A" });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [
      { op: "replace", path: "nickName", value: "Ally" },
      { op: "remove", path: "title" },
    ]);
    expect(mappedPatchToUser(mapping, before, after, current).fields).toEqual({
      name: "Ally",
    });
  });

  it("does not delete a metadata value another change just wrote", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "username" },
      { scim: "title", auth0: "app_metadata.role" },
      { scim: "userType", auth0: "app_metadata.role" },
    ]);
    const current = user({ username: "alice", app_metadata: { role: "dev" } });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [
      { op: "replace", path: "title", value: "lead" },
      { op: "remove", path: "userType" },
    ]);
    expect(
      mappedPatchToUser(mapping, before, after, current).fields.app_metadata,
    ).toEqual({ role: "lead" });
  });
});

describe("a non-string userName the user already has", () => {
  const mapping = compiled([
    { scim: "userName", auth0: "app_metadata.employeeNumber" },
    { scim: "title", auth0: "app_metadata.title" },
  ]);
  const current = user({ app_metadata: { employeeNumber: 1001 } });

  it("does not block an unrelated write such as a deactivation", () => {
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [
      { op: "replace", path: "active", value: false },
    ]);
    expect(mappedPatchToUser(mapping, before, after, current).fields).toEqual({
      blocked: true,
    });
    expect(
      mappedResourceToUser(mapping, { userName: 1001, active: false }, current)
        .fields.blocked,
    ).toBe(true);
  });

  it("still refuses a change to another non-string value", () => {
    expect(() =>
      mappedResourceToUser(mapping, { userName: 1002 }, current),
    ).toThrow(expect.objectContaining({ scimType: "invalidValue" }));
  });
});

describe("overlapping metadata paths in a PATCH", () => {
  it("applies changes in mapping order", () => {
    const mapping = compiled([
      { scim: "userName", auth0: "username" },
      { scim: "title", auth0: "app_metadata.org.department" },
      { scim: "name", auth0: "app_metadata.org" },
    ]);
    const current = user({
      username: "alice",
      app_metadata: { org: { department: "R&D", givenName: "Alice" } },
    });
    const before = mappedUserAttributes(mapping, current, undefined);
    const after = applyScimPatch(before, [
      { op: "remove", path: "title" },
      {
        op: "replace",
        path: "name",
        value: { givenName: "Alice", department: "Sales" },
      },
    ]);
    expect(
      mappedPatchToUser(mapping, before, after, current).fields.app_metadata,
    ).toEqual({ org: { givenName: "Alice", department: "Sales" } });
  });
});
