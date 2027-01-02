import type { DataAdapters, User } from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";

/** Compares text without accents and case, as some databases do by default. */
const fold = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

const IDENTIFIER = /(?:^|\s)(email|username|phone_number):(?:"([^"]*)"|(\S+))/;

/**
 * Makes searches for an email, username or phone number, and the unique index
 * per provider, ignore accents. For `getTestServer({ wrapDataAdapter })`.
 */
export function withLooseUserLookups(data: DataAdapters): DataAdapters {
  const { users } = data;
  const list: typeof users.list = async (tenantId, params = {}) => {
    const match = params.q?.match(IDENTIFIER);
    if (!match) return users.list(tenantId, params);
    const field = match[1] as "email" | "username" | "phone_number";
    const wanted = fold(match[2] ?? match[3] ?? "");
    const q = params.q?.replace(match[0], "").trim() || undefined;
    const all = await users.list(tenantId, {
      ...params,
      q,
      page: 0,
      per_page: 100,
    });
    const found = all.users.filter(
      (user) => fold(user[field] ?? "") === wanted,
    );
    const { page = 0, per_page = 50 } = params;
    return {
      ...all,
      users: found.slice(page * per_page, (page + 1) * per_page),
      length: found.length,
    };
  };
  const refuseTaken = async (tenantId: string, user: Partial<User>) => {
    if (!user.email) return;
    const { users: taken } = await list(tenantId, {
      q: `email:${user.email} provider:${user.provider}`,
    });
    if (taken.length > 0) {
      throw new HTTPException(409, { message: "User already exists" });
    }
  };
  return {
    ...data,
    users: {
      ...users,
      list,
      create: async (tenantId, user) => {
        await refuseTaken(tenantId, user);
        return users.create(tenantId, user);
      },
      rawCreate: async (tenantId, user, options) => {
        await refuseTaken(tenantId, user);
        return users.rawCreate(tenantId, user, options);
      },
    },
    transaction: (run) =>
      data.transaction((trx) => run(withLooseUserLookups(trx))),
  };
}
