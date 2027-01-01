import { afterEach, describe, expect, it, vi } from "vitest";
import { escapeLuceneValue } from "@authhero/adapter-interfaces";
import { listLogs } from "../src/r2-sql-logs/list";

// The WHERE clause the store sends for `q`, after the tenant condition.
async function conditions(q: string): Promise<string> {
  let query = "";
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    query = JSON.parse(init.body).query;
    return new Response(JSON.stringify({ success: true, data: [] }));
  });
  await listLogs({ accountId: "a", authToken: "t", warehouseName: "w" })("t1", {
    q,
  });
  const where = query.match(/WHERE ([\s\S]*?)\s+ORDER BY/)?.[1] ?? "";
  return where.replace(`tenant_id = 't1'`, "").replace(/^ AND /, "");
}

describe("r2 sql logs q", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads a quoted value as one value", async () => {
    const q = `user_id:"a" "z type:" description:"ip:b type:s x"`;
    expect(await conditions(q)).toBe(
      `"user_id" = 'a' AND "description" = 'ip:b type:s x'`,
    );
  });

  it("matches any of the values of a repeated field", async () => {
    const ids = ["auth0|a", "email|b"];
    const q = ids
      .map((id) => `user_id:${escapeLuceneValue(id)} type:s`)
      .join(" OR ");
    expect(await conditions(q)).toBe(
      `"user_id" IN ('auth0|a', 'email|b') AND "type" = 's'`,
    );
  });

  it.each([
    ["-type:s", `"type" != 's'`],
    ["NOT type:s", `"type" != 's'`],
    ["-type:s -type:f", `"type" NOT IN ('s', 'f')`],
    [`ip:"2001\\:678\\:x"`, `"ip" = '2001:678:x'`],
    [`description:"it's"`, `"description" = 'it''s'`],
    ["type:", ""],
    ["free text", ""],
  ])("%s", async (q, expected) => {
    expect(await conditions(q)).toBe(expected);
  });
});
