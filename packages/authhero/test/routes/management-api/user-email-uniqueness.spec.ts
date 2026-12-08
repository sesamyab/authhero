import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { getAdminToken } from "../../helpers/token";
import { getTestServer, TestServer } from "../../helpers/test-server";
import { getUsersByEmail } from "../../../src/helpers/users";

type ManagementClient = ReturnType<
  typeof testClient<TestServer["managementApp"]>
>;

/**
 * The management PATCH email-uniqueness check is scoped per connection, the way
 * Auth0 scopes it: only a row competing for the same login identifier blocks the
 * change. An `sms` identity is keyed by `phone_number` and a social identity by
 * its provider sub, so their `email` is profile data and can never shadow an
 * email login — and cluster-mates are the same person, not "another user".
 *
 * Regression for a production 409: patching the email of a database-connection
 * primary to the address carried by its own linked `sms` identity. See
 * findEmailConflict (helpers/users.ts).
 *
 * The seeded `email|userId` (foo@example.com, provider/connection "email") is the
 * primary under test; other rows are created through the raw adapter to bypass
 * the linking hooks.
 */
describe("management PATCH email uniqueness scoping", () => {
  const tenantId = "tenantId";
  const primaryId = "email|userId";
  const newEmail = "taken@example.com";

  function patchPrimary(
    managementClient: ManagementClient,
    token: string,
    json: Record<string, unknown>,
  ) {
    return managementClient.users[":user_id"].$patch(
      {
        param: { user_id: primaryId },
        json,
        header: { "tenant-id": tenantId },
      },
      { headers: { authorization: `Bearer ${token}` } },
    );
  }

  it("allows an email owned by a LINKED sms identity of the same user", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "sms|linked-secondary",
      email: newEmail,
      email_verified: false,
      phone_number: "+46700000001",
      provider: "sms",
      connection: "sms",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
      email_verified: true,
    });
    expect(res.status).toBe(200);

    const updated = await env.data.users.get(tenantId, primaryId);
    expect(updated!.email).toBe(newEmail);

    // The sms identity keeps its own phone identifier and is not rewritten.
    const sms = await env.data.users.get(tenantId, "sms|linked-secondary");
    expect(sms!.phone_number).toBe("+46700000001");
  });

  it("allows an email owned by an UNRELATED sms user (no linking involved)", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "sms|unrelated",
      email: newEmail,
      email_verified: false,
      phone_number: "+46700000002",
      provider: "sms",
      connection: "sms",
      is_social: false,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(200);
  });

  it("allows an email owned by an unrelated social user", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "google-oauth2|unrelated",
      email: newEmail,
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(200);
  });

  it("allows an email already moved onto a cluster-mate on another provider", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // Same connection as the target would be a conflict across clusters, but
    // this row is the same person — and a different provider, so the
    // (tenant_id, provider, email) unique index permits both rows.
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(200);
  });

  /**
   * A linked passwordless `email` secondary that already carries the new
   * address is a duplicate of the login row being written (no credential of its
   * own), so it is absorbed: removed, and the primary takes the address. Before,
   * this 409'd with "Another user with the same email address already exists."
   * and the email could never be changed. Other cluster-mates stay linked.
   */
  it("absorbs a linked passwordless identity that already holds the new email", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "google-oauth2|linked-social",
      email: newEmail,
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(200);

    const updated = await env.data.users.get(tenantId, primaryId);
    expect(updated!.email).toBe(newEmail);
    expect(
      await env.data.users.get(tenantId, "email|linked-secondary"),
    ).toBeNull();

    const social = await env.data.users.get(
      tenantId,
      "google-oauth2|linked-social",
    );
    expect(social!.linked_to).toBe(primaryId);
  });

  /**
   * A username-password cluster-mate on the SAME provider still 409s: it may own
   * the password row, so it is never absorbed, and the
   * (tenant_id, provider, email) unique index cannot hold both rows.
   */
  it("rejects an email held by a username-password cluster-mate on the same provider", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "auth2|root",
      email: "root@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: "auth2|root",
    });

    const res = await managementClient.users[":user_id"].$patch(
      {
        param: { user_id: "auth2|root" },
        json: { email: newEmail },
        header: { "tenant-id": tenantId },
      },
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(409);
    expect(
      await env.data.users.get(tenantId, "auth2|linked-secondary"),
    ).not.toBeNull();
  });

  it("does not absorb a passwordless identity linked to ANOTHER user", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|other-root",
      email: "other@example.com",
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });
    await env.data.users.create(tenantId, {
      user_id: "email|other-secondary",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: "email|other-root",
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);
    expect(
      await env.data.users.get(tenantId, "email|other-secondary"),
    ).not.toBeNull();
  });

  it("does not absorb when the patch moves the target off the email provider", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });

    await patchPrimary(managementClient, token, {
      email: newEmail,
      provider: "google-oauth2",
    });

    // The secondary is the only passwordless identity left for the address,
    // so it must survive whatever the outcome of the patch.
    expect(
      await env.data.users.get(tenantId, "email|linked-secondary"),
    ).not.toBeNull();
  });

  it("rejects before any write when the cascade could not rewrite a same-provider cluster-mate", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // B already holds the new address (absorbable); C holds another address on
    // the same provider, which the cascade could never move onto the new one.
    await env.data.users.create(tenantId, {
      user_id: "email|linked-b",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "email|linked-c",
      email: "third@example.com",
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);

    // Nothing changed.
    expect(await env.data.users.get(tenantId, "email|linked-b")).not.toBeNull();
    const primary = await env.data.users.get(tenantId, primaryId);
    expect(primary!.email).toBe("foo@example.com");
    const c = await env.data.users.get(tenantId, "email|linked-c");
    expect(c!.email).toBe("third@example.com");
  });

  it("rejects before any write when the cascade would collide with another user's row", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // B is absorbable; the linked auth2 identity is a cascade destination, and
    // an unrelated auth2 user already holds the new address on that provider.
    await env.data.users.create(tenantId, {
      user_id: "email|linked-b",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-password",
      email: "foo@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|someone-else",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);

    // Nothing changed.
    expect(await env.data.users.get(tenantId, "email|linked-b")).not.toBeNull();
    const primary = await env.data.users.get(tenantId, primaryId);
    expect(primary!.email).toBe("foo@example.com");
    const linked = await env.data.users.get(tenantId, "auth2|linked-password");
    expect(linked!.email).toBe("foo@example.com");
  });

  it("rejects before any write when two cascade destinations share a provider", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // B is absorbable. C and D are both auth2 cascade destinations: C already
    // holds the new address, so rewriting D onto it would collide with C.
    await env.data.users.create(tenantId, {
      user_id: "email|linked-b",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-c",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-d",
      email: "third@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);

    // Nothing changed.
    expect(await env.data.users.get(tenantId, "email|linked-b")).not.toBeNull();
    const primary = await env.data.users.get(tenantId, primaryId);
    expect(primary!.email).toBe("foo@example.com");
    const d = await env.data.users.get(tenantId, "auth2|linked-d");
    expect(d!.email).toBe("third@example.com");
  });

  it("still absorbs when a single cascade destination already holds the new address", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|linked-b",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|linked-c",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(200);
    expect(await env.data.users.get(tenantId, "email|linked-b")).toBeNull();
    const primary = await env.data.users.get(tenantId, primaryId);
    expect(primary!.email).toBe(newEmail);
  });

  it("does not absorb when a password is sent for a non-password connection", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
      connection: "email",
      password: "Test1234!secure",
    });
    expect(res.status).toBe(400);

    expect(
      await env.data.users.get(tenantId, "email|linked-secondary"),
    ).not.toBeNull();
    const primary = await env.data.users.get(tenantId, primaryId);
    expect(primary!.email).toBe("foo@example.com");
  });

  it("does not absorb when another validation rejects the patch", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|linked-secondary",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: primaryId,
    });

    // The username check runs after the email check; its 409 must not leave
    // the cluster short the redundant identity.
    await env.data.users.create(tenantId, {
      user_id: "email|has-username",
      email: "someone-else@example.com",
      email_verified: true,
      username: "takenname",
      provider: "email",
      connection: "email",
      is_social: false,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
      username: "takenname",
    });
    expect(res.status).toBe(409);
    expect(
      await env.data.users.get(tenantId, "email|linked-secondary"),
    ).not.toBeNull();
  });

  it("still rejects an email owned by an unrelated same-connection user", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    await env.data.users.create(tenantId, {
      user_id: "email|unrelated",
      email: newEmail,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);

    const unchanged = await env.data.users.get(tenantId, primaryId);
    expect(unchanged!.email).toBe("foo@example.com");
  });

  /**
   * The conflict lookup must read every page, not the single ten-row page
   * `getUsersByEmail` returns: the predicate *filters* candidates, so allowed
   * cross-connection rows can crowd the one row that genuinely conflicts out of
   * a truncated result set and let a duplicate through. Ten fillers on distinct
   * providers (the `(tenant_id, provider, email)` unique index forbids reusing
   * one) fill the first page.
   *
   * Row order within a page is storage-defined, so the test asserts its own
   * premise — that the conflicting row really is beyond page one — rather than
   * assuming it. If a future adapter orders differently the premise fails
   * loudly instead of the test passing vacuously.
   */
  it("finds a same-connection conflict beyond the first page of candidates", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    for (let i = 0; i < 10; i++) {
      const filler = `aa0${i}`;
      await env.data.users.create(tenantId, {
        user_id: `${filler}|filler`,
        email: newEmail,
        email_verified: true,
        provider: filler,
        connection: filler,
        is_social: true,
      });
    }

    // Same connection as the target, different provider — a genuine conflict
    // that only full pagination surfaces.
    await env.data.users.create(tenantId, {
      user_id: "zzz|unrelated",
      email: newEmail,
      email_verified: true,
      provider: "zzz",
      connection: "email",
      is_social: false,
    });

    const firstPage = await getUsersByEmail(env.data.users, tenantId, newEmail);
    expect(firstPage).toHaveLength(10);
    expect(firstPage.some((u) => u.user_id === "zzz|unrelated")).toBe(false);

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
    });
    expect(res.status).toBe(409);

    const unchanged = await env.data.users.get(tenantId, primaryId);
    expect(unchanged!.email).toBe("foo@example.com");
  });

  it("still rejects a same-connection conflict when `connection` targets a linked identity", async () => {
    const { managementApp, env } = await getTestServer();
    const managementClient = testClient(managementApp, env);
    const token = await getAdminToken();

    // The patched identity is the linked password row, not the primary.
    await env.data.users.create(tenantId, {
      user_id: "auth2|pw-secondary",
      email: "foo@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
      linked_to: primaryId,
    });
    await env.data.users.create(tenantId, {
      user_id: "auth2|unrelated",
      email: newEmail,
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });

    const res = await patchPrimary(managementClient, token, {
      email: newEmail,
      connection: "Username-Password-Authentication",
    });
    expect(res.status).toBe(409);
  });
});
