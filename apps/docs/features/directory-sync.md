---
title: Google Workspace Directory Sync
description: Bring users, groups and group memberships from a customer's Google Workspace into AuthHero with a google-apps enterprise connection, compatible with Auth0's Directory Sync.
---

# Google Workspace Directory Sync

Google Workspace can't push groups over [SCIM](./scim-provisioning.md), so AuthHero fetches the directory instead. A `google-apps` enterprise connection lets a customer's employees sign in with their Google accounts. With directory sync turned on, the connection also gets the customer's users, groups and memberships, whether or not they have signed in.

The Management API has the same paths, bodies and scopes as Auth0's [Directory Sync](https://auth0.com/docs/authenticate/protocols/scim/directory-sync), so scripts and Terraform configurations from Auth0 keep working.

- **Synced users are ordinary users.** A person who is synced and then signs in is the same user.
- **Synced groups are [connection groups](./user-groups.md).** Assign a role to a group, and its members get the role in their tokens. They lose it when they leave the Google group.
- **Suspended and deleted people are blocked**, and their sessions end.

## Set up the connection

### 1. Create an OAuth client at Google

In a Google Cloud project, enable the **Admin SDK API** and create an OAuth client of type _Web application_. Add `https://{your-auth-domain}/login/callback` as an authorized redirect URI.

### 2. Create the connection

```http
POST /api/v2/connections
Content-Type: application/json

{
  "name": "acme",
  "strategy": "google-apps",
  "options": {
    "client_id": "…apps.googleusercontent.com",
    "client_secret": "…",
    "domain": "acme.example",
    "map_user_id_to_id": true,
    "api_enable_users": true,
    "api_enable_groups": true,
    "set_user_root_attributes": "never_on_login"
  }
}
```

| Option                     | Description                                                                                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`                   | Required. Only Google Workspace accounts of this domain can sign in and are synced. `tenant_domain` and `domain_aliases` add more domains.                                        |
| `enforced_domains`         | Domains whose accounts can only sign in through this connection. See [Google Workspace Enforcement](./google-workspace-enforcement.md). Default none.                             |
| `map_user_id_to_id`        | Build the `user_id` from Google's stable id instead of the email. **Recommended for new connections.** Can only be set when the connection is created. See [User ids](#user-ids). |
| `api_enable_users`         | Ask the administrator for read access to the directory's users. Needed for directory sync. Default `false`.                                                                       |
| `api_enable_groups`        | Ask for read access to groups and their members too. Needs `api_enable_users`.                                                                                                    |
| `set_user_root_attributes` | Use `never_on_login` together with directory sync. Otherwise each sign-in overwrites the profile that the sync has written.                                                       |

The `name` and `strategy` of a Google Workspace connection can't be changed later, because users are tied to them.

### 3. Let the customer's administrator consent

The connection now has a `provisioning_ticket_url`, on the tenant's own host ([Tenant hosts and generated links](/deployment/tenant-hosts)). Send it to an administrator of the customer's Google Workspace. They sign in with Google and allow read access to the directory. The link is also on the connection's page in the admin UI.

The link holds no secret. AuthHero checks that the person who consents belongs to the connection's domain, has granted everything that was asked for, and really can read the directory. The tokens are encrypted when the server has an encryption key, and the Management API never returns them.

The setup has to be repeated when `client_id`, the domains or the enabled APIs change, and when the administrator who consented leaves the company or withdraws the consent. The next sync then fails with a message that says so.

### 4. Turn on directory sync

```http
POST /api/v2/connections/{id}/directory-provisioning
Content-Type: application/json

{
  "synchronize_automatically": true,
  "synchronize_groups": "all"
}
```

A connection has either directory sync or SCIM, not both.

## Configuration

| Method and path (under `/api/v2`)                                    | Scope                            |
| -------------------------------------------------------------------- | -------------------------------- |
| `POST /connections/{id}/directory-provisioning`                      | `create:directory_provisionings` |
| `GET /connections/{id}/directory-provisioning`                       | `read:directory_provisionings`   |
| `PATCH /connections/{id}/directory-provisioning`                     | `update:directory_provisionings` |
| `DELETE /connections/{id}/directory-provisioning`                    | `delete:directory_provisionings` |
| `GET /connections/{id}/directory-provisioning/default-mapping`       | `read:directory_provisionings`   |
| `POST /connections/{id}/directory-provisioning/synchronizations`     | `create:directory_provisionings` |
| `GET /connections/{id}/directory-provisioning/synchronized-groups`   | `read:directory_provisionings`   |
| `POST`, `PUT`, `DELETE …/directory-provisioning/synchronized-groups` | `update:directory_provisionings` |
| `GET /connections-directory-provisionings`                           | `read:directory_provisionings`   |

| Field                       | Description                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `mapping`                   | Pairs of `{ auth0, idp }`. Leave it out to get Auth0's default mapping. See [Attributes](#attributes). |
| `synchronize_automatically` | Sync again 30 minutes after the previous sync has finished. Default `false`.                           |
| `synchronize_groups`        | `all`, `selected` or `off`. Default `off`.                                                             |

Read the configuration to see how the last sync went: `last_synchronization_at`, `last_synchronization_status` (`completed` or `failed`) and `last_synchronization_error`.

### Selected groups

With `synchronize_groups: "selected"` only the groups in the selection are synced. `POST` adds groups to it, `PUT` replaces it, and `DELETE` takes groups out. `id` is the group's id in Google; the other fields are optional.

```http
PUT /api/v2/connections/{id}/directory-provisioning/synchronized-groups
Content-Type: application/json

{
  "groups": [
    { "id": "01abcdef2g3h4i5", "name": "Engineering", "email": "eng@acme.example" }
  ]
}
```

`GET` pages with `from` and `take`, and searches with `q`, for example `q=name:eng*`.

### Manual sync

`POST …/synchronizations` starts a sync. It answers `400` if the previous sync finished less than 30 minutes ago, and `409` if one is already waiting or running.

Without a durable engine, the request does one slice of the sync (10 seconds and 40 writes). A small directory is done within seconds, and the [scheduled job](#run-the-sync-on-your-server) finishes a large one. On a deployment whose tenant operations executor lists `directory-sync` (Cloudflare Workflows, say), the request hands the whole sync to a [`directory-sync` operation](../customization/multi-tenancy/tenant-operations.md#directory-syncs-directory-sync) instead. That operation continues slice by slice until the sync is done, also when nothing runs the scheduled job.

## Run the sync on your server

AuthHero has no scheduler of its own. **Nothing is synced automatically until your server calls `runDirectorySync`.** Call it every five minutes. It does nothing when no sync is due.

```ts
import { runDirectorySync } from "authhero";

export default {
  async scheduled(event: ScheduledEvent, env: Env, executionCtx) {
    await runDirectorySync({
      config, // the same config as you pass to init()
      env: { ...env, ISSUER: env.ISSUER },
      executionCtx,
    });
  },
};
```

On Node.js, use a timer or a cron package:

```ts
setInterval(
  () => {
    runDirectorySync({
      config,
      env: { ISSUER: "https://auth.example.com/" },
    }).catch(console.error);
  },
  5 * 60 * 1000,
);
```

| Option         | Description                                                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`       | The same config as `init()`. Synced users go through the same hooks, outbox and code executor as other users.                                                                                              |
| `env`          | The same environment as the app. `ISSUER` is required.                                                                                                                                                     |
| `executionCtx` | The Worker's execution context.                                                                                                                                                                            |
| `tenantId`     | Only sync this tenant's connections.                                                                                                                                                                       |
| `budgetMs`     | No new work is started after this time, except for the first user or group of a run. Default 25 seconds.                                                                                                   |
| `maxWrites`    | How many users, groups and batches of memberships to write at most. Every try that fails for a user counts as well. The default, 40, keeps a run within D1's limit of 1,000 queries per Worker invocation. |

A large directory takes several runs: a run that reaches a limit saves its position, and the next one continues. The result has `pending: true` when there is more to do, so you can call it again at once. The first sync is the big one, since later syncs only write what has changed. With the defaults it creates about 500 users an hour. Raise `maxWrites` on databases without D1's limit, or run the job every minute until the first sync is done.

Users who can't be synced, for example because their email address belongs to another user, don't hold up the ones behind them. A run remembers which users of the directory's current page are done or have failed, and the next run goes on with the others. A failed user is reported, and tried again in the next sync. What is saved goes by the user's id in the directory, so the next run can also continue when users were added, removed or reordered in between, or when the previous run was killed. A user that no run has got to yet is left as it is, and is never blocked for that.

Overlapping calls are allowed: only one run works on a connection at a time, and it holds a lease for that. A run that stalls for longer than its 3-minute lease, for example in a process that is suspended, can still make one more user or group write after another run has taken over. The run that took over doesn't undo it, but the next sync corrects it.

::: warning Workers for Platforms
A Worker in a dispatch namespace receives no `scheduled` events. Run the job from the control plane, once for each tenant, with the tenant's own database: `runDirectorySync({ config: { ...config, dataAdapter: tenantAdapter }, env, tenantId })`.
:::

The DynamoDB adapter doesn't support directory sync. Its Management API answers `501`.

## Users

### User ids

By default the `user_id` is `google-apps|{email}`, as in Auth0, so migrated users keep their ids. With `map_user_id_to_id` it is `google-apps|{Google's user id}`.

AuthHero remembers the Google id of every user of the connection, from a sign-in or a sync. When somebody's email changes, they keep their user, also with email-based ids: the `user_id` stays and `email` is updated. If an address is later given to another person, that person does **not** get the old user. With email-based ids they are refused at sign-in and reported in the sync, until the old user is removed. This can't happen with `map_user_id_to_id`.

### Attributes

The default mapping has 51 pairs and is returned by `GET …/default-mapping`. In a mapping, `idp` is the path in Google's [user resource](https://developers.google.com/workspace/admin/directory/reference/rest/v1/users#User) and `auth0` is where the value goes:

- a standard attribute, such as `given_name` or `nickname`;
- `app_metadata.{key}` or `user_metadata.{key}`;
- anything else is kept in the user's profile data.

The email always comes from `primaryEmail`. Attributes that identify a user or belong to AuthHero, such as `user_id` and `identities`, can't be mapped. When Google no longer has a value for a standard attribute, the last value is kept.

### Blocked users

| In Google                                | In AuthHero                                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Suspended or archived                    | Blocked, and sessions and refresh tokens are revoked. Unblocked when the user is active again. |
| Deleted                                  | The same. The user is not removed.                                                             |
| Moved to a domain outside the connection | The same.                                                                                      |

The sync only lifts blocks that it has set itself. A user that an administrator has blocked in AuthHero stays blocked, also when the sync had blocked the user first.

A user that is deleted in AuthHero, by itself or with the account it is linked to, is created again at the next sync as long as the person is active in the directory. Block the user, or take the person out of the directory, to keep them out.

::: warning Google reports deleted users for 20 days
AuthHero only blocks a user when Google says that they are deleted, never because they are missing from a list. Google says so for 20 days after the deletion. If no sync finishes in that time, the user is not blocked, though they still can't sign in with Google. Keep `synchronize_automatically` on.
:::

### Linked accounts

A synced user must be the primary account. Automatic linking always makes the synced user the primary one, and a link that would make it a secondary account is refused.

## Groups

- **Names** are kept as they are in Google, up to 150 characters, in any language. A group whose name has control or invisible characters is not synced, as described in [group names](./user-groups.md#group-names), and the sync error names it.
- **Duplicate names** are not synced, because group names have to be unique. Upper and lower case count as the same. The sync is marked failed, with the names in the error. If such a group was synced before, its members are still updated.
- **Nested groups** are flattened: the members of an inner group are also members of the outer group.
- **Members** of a group are read from Google within one run. A group whose members can't be read keeps the members it has. After several runs without an answer, the sync goes on with the other groups and is marked failed, with the group's name in the error. This can happen to a group too large to read within `budgetMs` (tens of thousands of members with the default of 25 seconds). Raise `budgetMs` for such directories.
- **Groups with everyone in the company** get all of the connection's users as members.
- **Members from outside the connection** are ignored.
- **Deleted and deselected groups** are removed at the next sync, with their roles. `synchronize_groups: "off"` leaves the groups as they are.

A group keeps its roles when it is renamed in Google.

## Logs

Each sync writes `directory_sync_started`, and then `directory_sync_completed` or `directory_sync_failed`, to the tenant's log. `details.summary` has the number of users, groups and memberships that were created, updated, blocked and removed. `details.error` has the problems with single users and groups, at most 100 of each. One bad user or group doesn't stop the sync: the others are synced, and the sync is marked failed.

## Differences from Auth0

- The administrator's tokens are never returned by the Management API.
- `api_enable_users` is off by default.
- An administrator's block is never lifted by the sync.
- A `Warning` response header, and the admin UI, tell when `set_user_root_attributes` isn't `never_on_login`.

## See also

- [User Groups](./user-groups.md)
- [SCIM Provisioning](./scim-provisioning.md)
- [Data Retention](../deployment/data-retention.md)
