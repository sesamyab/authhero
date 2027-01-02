import { describe, it, expect } from "vitest";
import {
  escapeLuceneValue,
  splitLuceneOrGroups,
  tokenizeLuceneQuery,
} from "@authhero/adapter-interfaces";
import { userLogsQuery } from "../../src/helpers/user-logs-query";

const IDS = ["auth0|one", 'auth0|odd " OR id\\', "email|linked"];
const CLAUSES = IDS.map((id) => `user_id:${escapeLuceneValue(id)}`);

// One OR group per id, starting with it.
function expectGroupPerId(q: string) {
  expect(splitLuceneOrGroups(q).map((group) => group[0])).toEqual(CLAUSES);
}

describe("userLogsQuery", () => {
  it.each([
    "",
    "type:s",
    "AND type:s",
    "and AND type:s",
    'description:"this OR that"',
    '"this OR that"',
    'description:"user_id:other"',
    "type:s AND",
    "NOT type:s",
    "type:s\n\tdescription:login",
    "type:s\\ ",
    "type:s\\ x\\ ",
    'description:"C:\\\\user_id:foo"',
    'description:"a\\" user_id:other "',
    '"user_id:auth0|other x"',
  ])("builds one group per id for %j", (callerQ) => {
    const result = userLogsQuery(IDS, callerQ);
    expect(result).toHaveProperty("q");
    if ("q" in result) expectGroupPerId(result.q);
  });

  it.each([
    "OR type:s",
    "OR OR type:s",
    "AND OR type:s",
    "or or type:s",
    "Or\tor type:s",
    "type:s OR type:f",
    "type:s OR",
    "type:s\nOR\ntype:f",
    "type:s\tor\ttype:f",
    'description:"open',
    '"open OR type:s',
    "type:s\\",
    "user_id:auth0|other",
    "-user_id:auth0|other",
    'user_id:"auth0|other"',
    "user_id=auth0|other",
    'USER_ID:"auth0|other"',
    '"user_id":auth0|other user_id:x',
    "-USER_ID=auth0|other",
    "NOT user_id:auth0|other",
    'description:"a\\\\" user_id:other',
  ])("refuses %j", (callerQ) => {
    expect(userLogsQuery(IDS, callerQ)).toHaveProperty("error");
  });

  it("keeps whitespace inside quoted values", () => {
    const result = userLogsQuery(
      ["auth0|one"],
      'type:s\tdescription:"first\tsecond\nthird"',
    );
    expect(result).toEqual({
      q: 'user_id:"auth0|one" type:s description:"first\tsecond\nthird"',
    });
  });

  it("accepts no clause on user_id from any fragments", () => {
    const fragments = ["user_id", "x", ":", "=", '"', "\\", " ", "-", "\t"];
    let queries = [""];
    const unexpected: string[] = [];
    for (let length = 0; length < 5; length++) {
      queries = queries.flatMap((q) => fragments.map((part) => q + part));
      for (const callerQ of queries) {
        const result = userLogsQuery(["a"], callerQ);
        if (!("q" in result)) continue;
        const [, ...added] = tokenizeLuceneQuery(result.q);
        // No token of the caller's may be read as a field named user_id.
        if (added.some((token) => /^-?user_id[:=]/i.test(token))) {
          unexpected.push(callerQ);
        }
      }
    }
    expect(unexpected).toEqual([]);
  });

  it("builds one group per id from any accepted fragments", () => {
    const fragments = ["OR", "or", "AND", "NOT", '"', "\\", " ", "\t", "\n"];
    fragments.push("type:s", "x", "-");
    let queries = [""];
    const unexpected: string[] = [];
    for (let length = 0; length < 4; length++) {
      queries = queries.flatMap((q) => fragments.map((part) => q + part));
      for (const callerQ of queries) {
        const result = userLogsQuery(IDS, callerQ);
        if (!("q" in result)) continue;
        const ids = splitLuceneOrGroups(result.q).map((group) => group[0]);
        if (ids.join() !== CLAUSES.join()) unexpected.push(callerQ);
      }
    }
    expect(unexpected).toEqual([]);
  });
});
