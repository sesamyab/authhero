import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { getTestServer } from "../helpers/test-server";
import createAdapters from "../../src/adapters";

const user = {
  user_id: "samlp|corp|alice",
  provider: "samlp",
  connection: "corp",
  email_verified: true,
  is_social: false,
};

describe("users.create conflicts", () => {
  it("answers 409 for an existing user_id", async () => {
    const { data } = getTestServer();
    await data.tenants.create({ id: "t1", friendly_name: "T1" } as never);
    await data.users.create("t1", user);
    // No email or username, so only the primary key can conflict.
    await expect(data.users.create("t1", user)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("recognizes a conflict drizzle wrapped, as its D1 driver does", async () => {
    const error = new DrizzleQueryError(
      "insert into users",
      [],
      new Error("D1_ERROR: UNIQUE constraint failed: users.user_id"),
    );
    const data = createAdapters({
      // Lazy, as drizzle's query builders are: it runs when awaited.
      insert: () => ({
        values: () => ({
          then: (_resolve: unknown, reject: (reason: unknown) => void) =>
            reject(error),
        }),
      }),
    } as never);
    await expect(data.users.create("t1", user)).rejects.toMatchObject({
      status: 409,
    });
  });
});
