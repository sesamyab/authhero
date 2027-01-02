import type { Kysely } from "kysely";
import { beforeEach, describe, expect, it } from "vitest";
import { escapeLuceneValue } from "@authhero/adapter-interfaces";
import createAdapters, { type Database } from "../../src";

const TENANT = "tenantId";

/** What looking up a user promises on every database and collation. */
export function defineUserIdentifierConformance(
  getDb: () => Promise<Kysely<Database>>,
) {
  describe("user identifiers", () => {
    let data: ReturnType<typeof createAdapters>;

    beforeEach(async () => {
      data = createAdapters(await getDb());
      await data.tenants.create({
        id: TENANT,
        friendly_name: "Test",
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: "Test",
      });
    });

    const create = (user_id: string, fields: object = {}) =>
      data.users.create(TENANT, {
        user_id,
        provider: user_id.split("|")[0]!,
        connection: "connection",
        email_verified: true,
        is_social: false,
        ...fields,
      });
    const find = async (q: string, params: object = {}) =>
      (await data.users.list(TENANT, { q, ...params })).users.map(
        (user) => user.user_id,
      );

    it.each([
      ["email", "jose@example.com", "josé@example.com"],
      ["email", "anna@example.com", "anna@exämple.com"],
      ["email", "anna@strasse.example.com", "anna@straße.example.com"],
      ["email", "anna@example.com", "ａnna@example.com"],
      ["email", "anna@example.com", "an\u00adna@example.com"],
      ["email", "mike@example.com", "m\u0130ke@example.com"],
      ["email", "mike@example.com", "mi\u212ae@example.com"],
      ["username", "jose", "josé"],
      ["username", "mike", "m\u0130ke"],
      ["username", "mike", "mi\u212ae"],
      ["username", "x\u023ajose", "x\u023ajosé"],
      ["username", "x\u023ajosè", "x\u023ajosé"],
      ["phone_number", "+46701234567", "＋46701234567"],
    ])("finds a user by its own %s: %s and %s", async (field, one, other) => {
      await create("auth0|one", { [field]: one });
      await create("email|other", { [field]: other });

      expect(await find(`${field}:"${one}"`)).toEqual(["auth0|one"]);
      expect(await find(`${field}:"${other}"`)).toEqual(["email|other"]);
      expect(
        await find(`${field}:"${one}" OR ${field}:"nobody@example.com"`),
      ).toEqual(["auth0|one"]);
      expect(await find(`${field}:"${one}" provider:email`)).toEqual([]);
    });

    it("finds an email given as the whole query", async () => {
      await create("auth0|one", { email: "jose@example.com" });
      await create("email|other", { email: "josé@example.com" });
      for (const q of ["jose@example.com", "JOSE@Example.com"]) {
        expect(await find(q)).toEqual(["auth0|one"]);
        expect(await find(`name:Nobody OR ${q}`)).toEqual(["auth0|one"]);
      }
      for (const q of ["josé@example.com", "JOSÉ@Example.com"]) {
        expect(await find(q)).toEqual(["email|other"]);
        expect(await find(`name:Nobody OR ${q}`)).toEqual(["email|other"]);
      }
    });

    describe("in a query with operators", () => {
      const ONE = "email:jose@example.com";
      const OTHER = 'email:"josé@example.com"';

      beforeEach(async () => {
        await create("auth0|jose", {
          email: "jose@example.com",
          username: "jose",
          name: "One",
          connection: "cafe",
        });
        await create("email|josé", {
          email: "josé@example.com",
          username: "josé",
          name: "Other",
          connection: "café",
        });
        await create("sms|none", {
          phone_number: "+46701234567",
          name: "None",
        });
      });

      it.each([
        // OR, in every position
        [`${ONE} OR name:Nobody`, ["auth0|jose"]],
        [`name:Nobody OR ${ONE}`, ["auth0|jose"]],
        [`name:None OR ${OTHER}`, ["email|josé", "sms|none"]],
        [`${ONE} OR ${OTHER}`, ["auth0|jose", "email|josé"]],
        ["name:Nobody OR jose@example.com", ["auth0|jose"]],
        ["name:Nobody OR auth0|jose", ["auth0|jose"]],
        ["name:Nobody OR auth0|josé", []],
        ["auth0|josé", []],
        ["name:Nobody OR username=jose", ["auth0|jose"]],
        ["name:Nobody OR user_id:auth0|josé", []],
        ["connection:café OR name:None", ["email|josé", "sms|none"]],
        // AND binds tighter than OR
        [`${ONE} AND provider:email OR name:None`, ["sms|none"]],
        [`name:None OR ${ONE} AND name:Other`, ["sms|none"]],
        [`name:None OR ${OTHER} AND name:Other`, ["email|josé", "sms|none"]],
        // NOT leaves out that user only. As before, it does not match a user
        // without a value.
        [`-${ONE}`, ["email|josé"]],
        [`NOT ${ONE}`, ["email|josé"]],
        [`NOT ${OTHER}`, ["auth0|jose"]],
        [`NOT -${ONE}`, ["auth0|jose"]],
        [`NOT ${ONE} AND NOT ${OTHER}`, []],
        [`NOT ${ONE} OR NOT ${OTHER}`, ["auth0|jose", "email|josé"]],
        [`NOT ${ONE} OR name:None`, ["email|josé", "sms|none"]],
        ["name:Nobody OR NOT username:josé", ["auth0|jose"]],
        ["NOT user_id:auth0|jose", ["email|josé", "sms|none"]],
        ["NOT user_id:auth0|josé name:One", ["auth0|jose"]],
        ["NOT connection:cafe", ["email|josé", "sms|none"]],
      ])("applies %s", async (q, expected) => {
        const params = { page: 0, per_page: 10, include_totals: true };
        for (const query of [q, `-_exists_:linked_to ${q}`]) {
          const result = await data.users.list(TENANT, { q: query, ...params });
          expect(result.users.map((user) => user.user_id).sort()).toEqual(
            expected,
          );
          expect(result.length).toBe(expected.length);
        }
      });

      it("leaves out linked users from every branch", async () => {
        await create("apple|linked", {
          email: "jose@example.com",
          linked_to: "auth0|jose",
        });
        expect(await find(`name:Nobody OR ${ONE}`)).toHaveLength(2);
        expect(await find(`-_exists_:linked_to name:Nobody OR ${ONE}`)).toEqual(
          ["auth0|jose"],
        );
      });
    });

    it.each([
      ["a quote", 'jo"se', 'jo"sé'],
      ["a backslash", "jo\\se", "jo\\sé"],
      ["a backslash at the end", "jose\\", "josé\\"],
      ["an operator", "jose OR name:None", "josé OR name:None"],
      ["a space and a parenthesis", "(jose) x", "(josé) x"],
      ["reserved characters", "-jo+se:*?", "-jo+sé:*?"],
    ])("compares a value with %s", async (_, one, other) => {
      await create("auth0|one", { username: one });
      await create("email|other", { username: other });
      await create("sms|none", { name: "None" });

      for (const [value, own, rest] of [
        [one, "auth0|one", "email|other"],
        [other, "email|other", "auth0|one"],
      ] as const) {
        const clause = `username:${escapeLuceneValue(value)}`;
        expect(await find(clause)).toEqual([own]);
        expect(await find(`name:Nobody OR ${clause}`)).toEqual([own]);
        expect(await find(`NOT ${clause}`)).toEqual([rest]);
        expect(await find(`name:Nobody OR NOT ${clause}`)).toEqual([rest]);
      }
    });

    it("compares a value escaped without quotes", async () => {
      await create("auth0|jo-se");
      await create("email|other", { linked_to: "auth0|jo-se" });
      expect(await find("user_id:auth0\\|jo\\-se")).toEqual(["auth0|jo-se"]);
      expect(await find("user_id:auth0\\|jo\\-sé OR name:None")).toEqual([]);
      expect(await find("-user_id:auth0\\|jo\\-se")).toEqual(["email|other"]);
    });

    it("fills a page and its total with the users asked for", async () => {
      for (let i = 0; i < 12; i++) {
        await create(`provider${i}|a`, { email: "josé@example.com" });
      }
      await create("zz|a", { email: "jose@example.com" });

      const params = { page: 0, per_page: 10, include_totals: true };
      const result = await data.users.list(TENANT, {
        q: "email:jose@example.com",
        ...params,
      });
      expect(result.users.map((user) => user.user_id)).toEqual(["zz|a"]);
      expect(result.length).toBe(1);
    });

    it("gets a user by its own id", async () => {
      await create("oidc|acme|jose");
      await create("email|linked", { linked_to: "oidc|acme|jose" });

      expect(await data.users.get(TENANT, "oidc|acme|josé")).toBeNull();
      const user = await data.users.get(TENANT, "oidc|acme|jose");
      expect(user?.identities).toHaveLength(2);
      expect(await find('linked_to:"oidc|acme|jose"')).toEqual([
        "email|linked",
      ]);
      expect(await find('linked_to:"oidc|acme|josé"')).toEqual([]);
    });

    it.each([
      ["mike", "m\u0130ke"],
      ["mike", "mi\u212ae"],
      ["x\u023ajosè", "x\u023ajosé"],
      ["x\u023ejosè", "x\u023ejosé"],
    ])("tells the ids %s and %s apart", async (one, other) => {
      await create(`oidc|acme|${one}`);
      await create("email|linked", { linked_to: `oidc|acme|${one}` });
      await data.scimExternalIds.create(TENANT, {
        connection_id: "connection",
        external_id: one,
        user_id: `oidc|acme|${one}`,
      });
      const byExternalId = (id: string) =>
        data.scimExternalIds.getByExternalId(TENANT, "connection", id);
      const byUserId = (id: string) =>
        data.scimExternalIds.getByUserId(
          TENANT,
          "connection",
          `oidc|acme|${id}`,
        );

      expect(await data.users.get(TENANT, `oidc|acme|${one}`)).not.toBeNull();
      expect(await data.users.get(TENANT, `oidc|acme|${other}`)).toBeNull();
      expect(await find(`linked_to:"oidc|acme|${one}"`)).toHaveLength(1);
      expect(await find(`linked_to:"oidc|acme|${other}"`)).toEqual([]);
      expect(await byExternalId(one)).not.toBeNull();
      expect(await byExternalId(other)).toBeNull();
      expect(await byUserId(one)).not.toBeNull();
      expect(await byUserId(other)).toBeNull();
    });

    it("gets a mapping by its own external id", async () => {
      await data.scimExternalIds.create(TENANT, {
        connection_id: "connection",
        external_id: "jose",
        user_id: "oidc|acme|jose",
      });
      const byExternalId = (id: string) =>
        data.scimExternalIds.getByExternalId(TENANT, "connection", id);

      expect(await byExternalId("josé")).toBeNull();
      expect((await byExternalId("jose"))?.user_id).toBe("oidc|acme|jose");
    });
  });
}
