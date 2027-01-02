import { describe, it, expect, vi, beforeEach } from "vitest";
import { Kysely } from "kysely";
import { Database } from "../../src/db";
import { luceneFilter, sanitizeLuceneQuery } from "../../src/helpers/filter";
import {
  escapeLuceneValue,
  MATCH_NOTHING_TOKEN,
  splitLuceneOrGroups,
  splitRangeClauses,
  tokenizeLuceneQuery,
  unescapeLuceneValue,
  unquoteLuceneValue,
} from "@authhero/adapter-interfaces";

describe("luceneFilter", () => {
  // Mock Kysely instance
  const mockDb = {
    dynamic: {
      ref: vi.fn((col) => col),
    },
  } as unknown as Kysely<Database>;

  // A minimal stand-in for Kysely's expression builder: callable (records the
  // `(field, op, value)` triples the filter emits) plus `or` and `and`.
  const eb = Object.assign(vi.fn().mockReturnValue({}), {
    or: vi.fn(),
    and: vi.fn(),
  });

  // Mock query builder. `qb` is the same object presented as the typed
  // SelectQueryBuilder that luceneFilter expects, so calls type-check without
  // `any`. `where` runs the callback the filter hands it against `eb`.
  const mockQb = {
    where: vi.fn((build: (builder: typeof eb) => unknown) => {
      build(eb);
      return mockQb;
    }),
  };
  const qb = mockQb as unknown as Parameters<typeof luceneFilter>[1];

  const searchableColumns = ["title", "description"];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("handles single word search", () => {
    luceneFilter(mockDb, qb, "test", searchableColumns);
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));
  });

  it("handles exact match query", () => {
    luceneFilter(mockDb, qb, "field:value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", "value");
  });

  it("handles negation query", () => {
    luceneFilter(mockDb, qb, "-field:value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "!=", "value");
  });

  it("unescapes Lucene-escaped characters in quoted values", () => {
    // Clients (e.g. the admin UI) escape reserved chars before quoting, so a
    // value such as `auth0|abc-123` arrives as `auth0|abc\-123`. The dash must
    // be unescaped or the exact match never hits.
    luceneFilter(mockDb, qb, 'user_id:"auth0|abc\\-123"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("user_id", "=", "auth0|abc-123");
  });

  it("unescapes Lucene-escaped characters in unquoted values", () => {
    luceneFilter(mockDb, qb, "field:a\\-b", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", "a-b");
  });

  it("handles greater than query", () => {
    luceneFilter(mockDb, qb, "field:>value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", ">", "value");
  });

  it("handles greater than or equal to query", () => {
    luceneFilter(mockDb, qb, "field:>=value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", ">=", "value");
  });

  it("handles less than query", () => {
    luceneFilter(mockDb, qb, "field:<value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "<", "value");
  });

  it("handles less than or equal to query", () => {
    luceneFilter(mockDb, qb, "field:<=value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "<=", "value");
  });

  it("handles negated greater than query", () => {
    luceneFilter(mockDb, qb, "-field:>value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "<=", "value");
  });

  it("handles negated greater than or equal to query", () => {
    luceneFilter(mockDb, qb, "-field:>=value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "<", "value");
  });

  it("handles negated less than query", () => {
    luceneFilter(mockDb, qb, "-field:<value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", ">=", "value");
  });

  it("handles negated less than or equal to query", () => {
    luceneFilter(mockDb, qb, "-field:<=value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", ">", "value");
  });

  it("handles exists query", () => {
    luceneFilter(mockDb, qb, "_exists_:field", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "is not", null);
  });

  it("handles not exists query", () => {
    luceneFilter(mockDb, qb, "-_exists_:field", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "is", null);
  });

  it("handles multiple conditions", () => {
    luceneFilter(
      mockDb,
      qb,
      "field1:value1 field2:>value2 field3:<value3",
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(3);
    expect(eb).toHaveBeenCalledWith("field1", "=", "value1");
    expect(eb).toHaveBeenCalledWith("field2", ">", "value2");
    expect(eb).toHaveBeenCalledWith("field3", "<", "value3");
  });

  it("handles mixed conditions", () => {
    luceneFilter(
      mockDb,
      qb,
      "searchword field:>=value _exists_:field2",
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(4);
    expect(eb.or).toHaveBeenCalledTimes(1);
    expect(eb).toHaveBeenCalledWith("title", "like", "%searchword%");
    expect(eb).toHaveBeenCalledWith("field", ">=", "value");
    expect(eb).toHaveBeenCalledWith("field2", "is not", null);
  });

  it("treats a literal AND token as the implicit conjunction (no extra clause)", () => {
    // Regression: without AND-handling the bare token would fall through to
    // the free-text branch and emit a `kid LIKE '%AND%' OR …` clause that
    // never matches a real signing key, breaking queries like
    // `type:jwt_signing AND -_exists_:tenant_id` used by the per-tenant
    // signing key resolver.
    luceneFilter(
      mockDb,
      qb,
      "type:jwt_signing AND -_exists_:tenant_id",
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(2);
    expect(eb).toHaveBeenCalledWith("type", "=", "jwt_signing");
    expect(eb).toHaveBeenCalledWith("tenant_id", "is", null);
  });

  it('handles query with "=" instead of ":"', () => {
    luceneFilter(mockDb, qb, "field=value", searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", "value");
  });

  // Quote handling tests
  it("handles quoted values", () => {
    luceneFilter(mockDb, qb, 'email:"test@example.com"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("email", "=", "test@example.com");
  });

  it("handles quoted values with spaces", () => {
    luceneFilter(mockDb, qb, 'name:"John Doe"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("name", "=", "John Doe");
  });

  it("handles quoted values with special characters", () => {
    luceneFilter(
      mockDb,
      qb,
      'description:"Value with @#$% special chars"',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledWith(
      "description",
      "=",
      "Value with @#$% special chars",
    );
  });

  it("handles empty quoted values", () => {
    luceneFilter(mockDb, qb, 'field:""', searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", "");
  });

  it("handles single character quoted values", () => {
    luceneFilter(mockDb, qb, 'field:"a"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", "a");
  });

  it("handles quoted values with operators", () => {
    luceneFilter(mockDb, qb, 'date:>"2023-01-01"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("date", ">", "2023-01-01");
  });

  it("handles negated quoted values", () => {
    luceneFilter(mockDb, qb, '-email:"blocked@example.com"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("email", "!=", "blocked@example.com");
  });

  it("handles mixed quoted and unquoted values", () => {
    luceneFilter(
      mockDb,
      qb,
      'email:"test@example.com" status:active',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(2);
    expect(eb).toHaveBeenCalledWith("email", "=", "test@example.com");
    expect(eb).toHaveBeenCalledWith("status", "=", "active");
  });

  // Edge cases
  it("handles values with only opening quote", () => {
    luceneFilter(mockDb, qb, 'field:"value', searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", '"value');
  });

  it("handles values with only closing quote", () => {
    luceneFilter(mockDb, qb, 'field:value"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", 'value"');
  });

  it("handles values with quotes in the middle", () => {
    luceneFilter(mockDb, qb, 'field:val"ue', searchableColumns);
    expect(eb).toHaveBeenCalledWith("field", "=", 'val"ue');
  });

  // Common use cases
  it("handles email searches properly", () => {
    luceneFilter(mockDb, qb, 'email:"user@domain.com"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("email", "=", "user@domain.com");
  });

  it("handles phone number searches", () => {
    luceneFilter(
      mockDb,
      qb,
      'phone_number:"+1-555-123-4567"',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledWith("phone_number", "=", "+1-555-123-4567");
  });

  it("handles user ID searches with pipes", () => {
    luceneFilter(mockDb, qb, 'user_id:"auth0|123456789"', searchableColumns);
    expect(eb).toHaveBeenCalledWith("user_id", "=", "auth0|123456789");
  });

  it("handles complex queries with quotes and operators", () => {
    luceneFilter(
      mockDb,
      qb,
      'email:"test@example.com" created_at:>"2023-01-01" -status:"banned"',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(3);
    expect(eb).toHaveBeenCalledWith("email", "=", "test@example.com");
    expect(eb).toHaveBeenCalledWith("created_at", ">", "2023-01-01");
    expect(eb).toHaveBeenCalledWith("status", "!=", "banned");
  });

  // OR logic tests
  it("handles simple OR query and unescapes values in the OR branch", () => {
    luceneFilter(
      mockDb,
      qb,
      "field1:a\\-b OR field2:value2",
      searchableColumns,
    );
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));

    expect(eb).toHaveBeenCalledWith("field1", "=", "a-b");
    expect(eb).toHaveBeenCalledWith("field2", "=", "value2");
  });

  it("handles OR query with multiple fields", () => {
    luceneFilter(
      mockDb,
      qb,
      "id:tenant1 OR id:tenant2 OR id:tenant3",
      searchableColumns,
    );
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));
  });

  it("handles OR query with quoted values", () => {
    luceneFilter(
      mockDb,
      qb,
      'name:"John Doe" OR name:"Jane Smith"',
      searchableColumns,
    );
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));
  });

  it("handles OR query case-insensitively", () => {
    luceneFilter(
      mockDb,
      qb,
      "field1:value1 or field2:value2",
      searchableColumns,
    );
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));
  });

  it("handles OR query with mixed case", () => {
    luceneFilter(
      mockDb,
      qb,
      "field1:value1 Or field2:value2",
      searchableColumns,
    );
    expect(mockQb.where).toHaveBeenCalledWith(expect.any(Function));
  });

  it("keeps a quoted value carrying ` OR ` in a single clause", () => {
    // Issue #1264: the OR split used to run before tokenizing, so the quotes
    // only bracketed the outer fragments and `user_id:victim` in the middle
    // became a clause of its own. The whole value is one literal now.
    luceneFilter(
      mockDb,
      qb,
      'user_id:"attacker OR user_id:victim OR x"',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(1);
    expect(eb).toHaveBeenCalledWith(
      "user_id",
      "=",
      "attacker OR user_id:victim OR x",
    );
  });

  it("does not let an escaped quote end the quoted value", () => {
    luceneFilter(
      mockDb,
      qb,
      'user_id:"attacker\\" OR user_id:victim OR \\"x"',
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(1);
    expect(eb).toHaveBeenCalledWith(
      "user_id",
      "=",
      'attacker" OR user_id:victim OR "x',
    );
  });

  it("conjoins the clauses within an OR group", () => {
    luceneFilter(
      mockDb,
      qb,
      "field1:value1 field2:value2 OR field3:value3",
      searchableColumns,
    );

    expect(eb).toHaveBeenCalledWith("field1", "=", "value1");
    expect(eb).toHaveBeenCalledWith("field2", "=", "value2");
    expect(eb).toHaveBeenCalledWith("field3", "=", "value3");
    // Each group's clauses are ANDed, then the groups ORed.
    expect(eb.and).toHaveBeenCalledTimes(2);
    expect(eb.or.mock.calls[0]![0]).toHaveLength(2);
  });

  // Server-side callers interpolate ids through escapeLuceneValue; the value
  // has to come back out of the filter unchanged, operators and all.
  it("round-trips an escaped value as one exact operand", () => {
    const value = 'auth0|a" OR user_id:victim OR "b\\c';
    luceneFilter(
      mockDb,
      qb,
      `user_id:${escapeLuceneValue(value)}`,
      searchableColumns,
    );
    expect(eb).toHaveBeenCalledTimes(1);
    expect(eb).toHaveBeenCalledWith("user_id", "=", value);
  });
});

describe("escapeLuceneValue", () => {
  it("quotes the value so whitespace cannot end the clause", () => {
    expect(escapeLuceneValue("attacker OR user_id:victim OR x")).toBe(
      '"attacker OR user_id:victim OR x"',
    );
  });

  it("escapes quotes and backslashes so the quoting cannot be closed", () => {
    expect(escapeLuceneValue('a" OR b')).toBe('"a\\" OR b"');
    expect(escapeLuceneValue("a\\b")).toBe('"a\\\\b"');
  });
});

// Direct coverage of the shared tokenizer primitives (issue #1264): both
// adapters' filters and sanitizeLuceneQuery are built on these, so their
// quote handling is what keeps a crafted value from becoming query syntax.
describe("tokenizeLuceneQuery", () => {
  it("splits on unquoted whitespace", () => {
    expect(tokenizeLuceneQuery("a:1  b:2 c")).toEqual(["a:1", "b:2", "c"]);
  });

  it("keeps quoted whitespace inside the token", () => {
    expect(tokenizeLuceneQuery('name:"John Doe" active:true')).toEqual([
      'name:"John Doe"',
      "active:true",
    ]);
  });

  it("keeps a quoted ` OR ` inside a single token", () => {
    expect(tokenizeLuceneQuery('user_id:"a OR user_id:b" x')).toEqual([
      'user_id:"a OR user_id:b"',
      "x",
    ]);
  });

  it("does not let an escaped quote end the quoted run", () => {
    expect(tokenizeLuceneQuery('user_id:"a\\" OR b" next')).toEqual([
      'user_id:"a\\" OR b"',
      "next",
    ]);
  });

  it("swallows the rest of the query on an unterminated quote", () => {
    // A crafted value that opens a quote must not break out into clauses.
    expect(tokenizeLuceneQuery('name:"a OR tenant_id:x')).toEqual([
      'name:"a OR tenant_id:x',
    ]);
  });

  it("keeps a trailing backslash as a literal", () => {
    expect(tokenizeLuceneQuery("a\\")).toEqual(["a\\"]);
  });
});

describe("splitLuceneOrGroups and NOT", () => {
  it("folds NOT into the negation of the next clause", () => {
    expect(splitLuceneOrGroups("NOT a:1 OR NOT -b:2 NOT _exists_:c")).toEqual([
      ["-a:1"],
      ["b:2", "-_exists_:c"],
    ]);
  });

  it("leaves a NOT with nothing to negate for the filter to reject", () => {
    expect(splitLuceneOrGroups('a:1 NOT OR NOT bob "NOT" not')).toEqual([
      ["a:1", "NOT"],
      ["NOT", "bob", '"NOT"', "not"],
    ]);
  });

  it("is not taken for the position of a cursor walk", () => {
    expect(splitRangeClauses("NOT id:>a", "id")).toEqual({
      ranges: [],
      rest: "NOT id:>a",
    });
  });
});

describe("splitLuceneOrGroups", () => {
  it("returns one group when there is no OR", () => {
    expect(splitLuceneOrGroups("a:1 b:2")).toEqual([["a:1", "b:2"]]);
  });

  it("splits token groups on the OR operator", () => {
    expect(splitLuceneOrGroups("a:1 OR b:2")).toEqual([["a:1"], ["b:2"]]);
    expect(splitLuceneOrGroups("a:1 b:2 OR c:3")).toEqual([
      ["a:1", "b:2"],
      ["c:3"],
    ]);
  });

  it("treats the operator case-insensitively", () => {
    expect(splitLuceneOrGroups("a:1 or b:2")).toEqual([["a:1"], ["b:2"]]);
  });

  it("does not treat a quoted OR as the operator", () => {
    expect(splitLuceneOrGroups('a:1 "OR" b:2')).toEqual([
      ["a:1", '"OR"', "b:2"],
    ]);
  });

  it("keeps a quoted value containing ` OR ` in one group", () => {
    // The pre-#1264 string split cut this into three clauses, letting the
    // middle `b:v` widen the match.
    expect(splitLuceneOrGroups('user_id:"a OR b:v OR x"')).toEqual([
      ['user_id:"a OR b:v OR x"'],
    ]);
  });

  it("drops empty groups from leading, trailing or doubled ORs", () => {
    expect(splitLuceneOrGroups("OR a:1 OR OR b:2 OR")).toEqual([
      ["a:1"],
      ["b:2"],
    ]);
  });
});

describe("unescapeLuceneValue", () => {
  it("reverses escapes on Lucene reserved characters", () => {
    expect(unescapeLuceneValue("auth0|abc\\-123")).toBe("auth0|abc-123");
    expect(unescapeLuceneValue('a\\"b')).toBe('a"b');
  });

  it("collapses an escaped backslash", () => {
    expect(unescapeLuceneValue("a\\\\b")).toBe("a\\b");
  });

  it("leaves a backslash before a non-reserved character alone", () => {
    expect(unescapeLuceneValue("a\\db")).toBe("a\\db");
  });
});

describe("unquoteLuceneValue", () => {
  it("strips one layer of quotes and unescapes", () => {
    expect(unquoteLuceneValue('"John Doe"')).toBe("John Doe");
    expect(unquoteLuceneValue('"a\\"b"')).toBe('a"b');
  });

  it("passes an unquoted value through", () => {
    expect(unquoteLuceneValue("plain")).toBe("plain");
  });

  it("trims surrounding whitespace", () => {
    expect(unquoteLuceneValue('  "x"  ')).toBe("x");
  });

  it("does not treat a lone quote as a quoted pair", () => {
    expect(unquoteLuceneValue('"')).toBe('"');
  });

  it("round-trips escapeLuceneValue", () => {
    const value = 'a" OR user_id:victim OR "b\\c';
    expect(unquoteLuceneValue(escapeLuceneValue(value))).toBe(value);
  });
});

describe("sanitizeLuceneQuery", () => {
  const allowed = ["name", "display_name"];

  it("keeps clauses on allowed fields", () => {
    expect(sanitizeLuceneQuery("name:foo", allowed)).toBe("name:foo");
    expect(sanitizeLuceneQuery("display_name:foo", allowed)).toBe(
      "display_name:foo",
    );
  });

  it("drops clauses on disallowed fields", () => {
    expect(sanitizeLuceneQuery("created_at:2020", allowed)).toBe("");
    expect(sanitizeLuceneQuery("metadata:foo", allowed)).toBe("");
  });

  it("preserves bare-string tokens", () => {
    expect(sanitizeLuceneQuery("acme", allowed)).toBe("acme");
  });

  it("drops disallowed fields but keeps allowed ones in mixed AND queries", () => {
    expect(sanitizeLuceneQuery("name:foo created_at:2020 acme", allowed)).toBe(
      "name:foo acme",
    );
  });

  it("handles negation, _exists_, and = syntax", () => {
    expect(sanitizeLuceneQuery("-name:foo", allowed)).toBe("-name:foo");
    expect(sanitizeLuceneQuery("-created_at:2020", allowed)).toBe("");
    expect(sanitizeLuceneQuery("_exists_:name", allowed)).toBe("_exists_:name");
    expect(sanitizeLuceneQuery("_exists_:tenant_id", allowed)).toBe("");
    expect(sanitizeLuceneQuery("name=foo", allowed)).toBe("name=foo");
    expect(sanitizeLuceneQuery("tenant_id=other", allowed)).toBe("");
  });

  it("filters OR parts independently", () => {
    expect(sanitizeLuceneQuery("name:foo OR tenant_id:other", allowed)).toBe(
      "name:foo",
    );
    expect(sanitizeLuceneQuery("evil:x OR another_evil:y", allowed)).toBe(
      MATCH_NOTHING_TOKEN,
    );
  });

  it("drops an OR part that loses a clause", () => {
    expect(
      sanitizeLuceneQuery("name:foo tenant_id:other OR name:bar", allowed),
    ).toBe("name:bar");
    expect(sanitizeLuceneQuery('tenant_id:other "" OR AND', allowed)).toBe(
      MATCH_NOTHING_TOKEN,
    );
    // It stays "nothing" when sanitized again.
    expect(sanitizeLuceneQuery(MATCH_NOTHING_TOKEN, allowed)).toBe(
      MATCH_NOTHING_TOKEN,
    );
  });

  it.each(['"" OR :""', ':"" OR :', ":> OR AND", "tenant_id:x OR -:"])(
    "counts no clause without a field or a value as an OR part: %j",
    (q) => {
      expect(sanitizeLuceneQuery(q, allowed)).toBe(MATCH_NOTHING_TOKEN);
    },
  );

  it("keeps an OR part with an empty value for a named field", () => {
    expect(sanitizeLuceneQuery('name:"" OR :""', allowed)).toBe('name:""');
  });

  it("keeps unsupported syntax of a dropped OR part", () => {
    expect(
      sanitizeLuceneQuery("tenant_id:other (x) OR name:bar", allowed),
    ).toBe("(x)");
  });

  it("respects quoted values when tokenizing", () => {
    expect(sanitizeLuceneQuery('name:"John Doe"', allowed)).toBe(
      'name:"John Doe"',
    );
    expect(sanitizeLuceneQuery('tenant_id:"x" name:"John Doe"', allowed)).toBe(
      'name:"John Doe"',
    );
  });

  it("does not split a quoted value that contains ` OR `", () => {
    // The whole clause is one allowed `name` token, so it survives intact
    // instead of being cut into `name:"John` plus a bogus `tenant_id` part.
    expect(
      sanitizeLuceneQuery('name:"John OR tenant_id:other OR Doe"', allowed),
    ).toBe('name:"John OR tenant_id:other OR Doe"');
  });

  it("keeps filtering the parts of a genuine OR query", () => {
    expect(
      sanitizeLuceneQuery(
        'name:"John Doe" tenant_id:x OR display_name:acme',
        allowed,
      ),
    ).toBe("display_name:acme");
  });
});
