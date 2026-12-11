# Design: Google Workspace Directory Sync

- **Status:** Phase 1, the Auth0-compatible core, is implemented. Phase 2 is the
  AuthHero extensions (§10). Where this document and the shipped behaviour differ, the
  user-facing reference is `apps/docs/features/directory-sync.md`.
- **Created:** 2026-12-11
- **Related:** [SCIM inbound provisioning](./scim-inbound-provisioning.md), user
  groups (`apps/docs/features/user-groups.md`)
- **Out of scope:** writing to Google; sources other than Google (the model
  allows them, see §10.8)

---

## 1. Summary

Google Workspace cannot push groups over SCIM, so the directory has to be
pulled. Auth0 does this with _Directory Sync_ on `google-apps` enterprise
connections. AuthHero gets the same feature with the same Management API, so a
tenant that moves from Auth0 keeps its scripts, its Terraform and its user ids.

Four parts:

1. a `google-apps` enterprise strategy (Google OIDC, locked to the customer's
   domains);
2. a setup flow where a Google administrator grants read access to the
   directory;
3. the `directory-provisioning` Management API;
4. a sync engine that a host runs from its own cron.

Synced groups are ordinary `connection` groups. Roles, nesting and
`helpers/effective-authorization.ts` need no change: a Google group gives a role
as soon as somebody assigns a role to it.

## 2. What Auth0 does, and where that is written

Checked 2026-12-11. The source decides where a doc page and the source disagree.

| Fact                                                                                                                 | Source                                                                 |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Paths, bodies, scopes, status codes, error texts                                                                     | Management API OpenAPI file in `auth0/docs-v2`; `node-auth0` (d420b85) |
| Default mapping (51 pairs, incl. `suspended → blocked`)                                                              | Recorded response in `terraform-provider-auth0`                        |
| `POST` with `{}` gives the default mapping, `synchronize_automatically: false`, `synchronize_groups: "off"`          | Same recordings                                                        |
| `last_synchronization_*` are left out until the first sync; status is `completed` or `failed`                        | Recordings; My Organization OpenAPI file                               |
| `provisioning_ticket_url` is a top-level field, `https://{domain}/p/google-apps/{ticket}`                            | Recordings                                                             |
| Log events `directory_sync_started`, `directory_sync_completed`, `directory_sync_failed` and their `details`         | `tenant-logs/logs-schema.json` in `auth0/docs-v2`                      |
| Auto sync 30 min after the previous one finished; manual sync within 30 min gives 400                                | Docs, _Use Directory Sync_                                             |
| Duplicate names (case-insensitive) do not sync and the sync is marked failed                                         | Docs, _Limits_                                                         |
| Google reports a deletion for 20 days only; a deleted group is removed from the selection                            | Docs, _Limits_                                                         |
| A linked synced user must be the primary account                                                                     | Docs, _Limits_                                                         |
| `user_id` is `google-apps\|<email>`; with `map_user_id_to_id`, `google-apps\|<Google id>`. The option is create-only | Docs, _Google Workspace_; literal ids in community thread 93311        |

A staff reply in another community thread (182837) says that enterprise ids also
contain the connection name. The literal `google-apps` ids that people have
published do not, so AuthHero follows the literal ids.

### 2.1 Not possible to verify

| Question                                                                         | What AuthHero does until we know                                                                          |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Is the Auth0 user deleted or blocked when the Google user is deleted?            | Blocks the user and ends the sessions. It can be undone. One function (`deprovisionUser`) decides (§7.3). |
| Is a member of a nested group a member of the outer group in Auth0?              | Yes (`flatten`), as the spec for this work asks.                                                          |
| Which `status` does the manual sync response hold?                               | `pending`.                                                                                                |
| How does Auth0 treat group names that are not ASCII?                             | Keeps the name as it is (§8).                                                                             |
| What happens to a group that is removed from the selection but exists in Google? | The group is removed from AuthHero, so no stale membership keeps giving a role (§7.4).                    |
| Does switching `synchronize_groups` to `off` remove groups?                      | No. The groups stay, but are no longer updated.                                                           |

## 3. The `google-apps` strategy

Sign-in is the Google OIDC code flow with PKCE, as in `google-oauth2`. The
differences:

- **Enterprise, not social** (`is_social: false`, listed with the enterprise
  strategies).
- **Locked to the customer's domains.** The allowed set is `domain`,
  `tenant_domain` and `domain_aliases`. Sign-in needs a verified email, an `hd`
  claim in the set and an email domain in the set. `hd` is sent to Google as a
  hint, but only the claim is trusted. No configured domain means that nobody can
  sign in. A consumer Google account has no `hd` claim and is refused.
- **`options.scope`** is an array in Auth0's `google-apps` connections and a
  string elsewhere in AuthHero. Both are accepted on write, so an exported Auth0
  connection can be posted as it is.

### 3.1 Options

| Option                                                                      | Default                      | Notes                                                                              |
| --------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| `domain`, `tenant_domain`, `domain_aliases`                                 | –                            | Allowed domains. `domain` is required when the connection is created.              |
| `client_id`, `client_secret`                                                | –                            | The customer's or the tenant's Google OAuth client.                                |
| `api_enable_users`                                                          | `false` (Auth0 docs: `true`) | Asks for the user scope in the setup flow.                                         |
| `api_enable_groups`                                                         | `false`                      | Needs `api_enable_users`.                                                          |
| `map_user_id_to_id`                                                         | `false`                      | Can only be set on create. Docs and admin UI recommend `true` for new connections. |
| `set_user_root_attributes`                                                  | as for other strategies      | `never_on_login` is recommended together with directory sync (§5.3).               |
| `admin_access_token`, `admin_access_token_expiresin`, `admin_refresh_token` | –                            | Written by the setup flow. Accepted on write, never returned (§4.3).               |
| `ext_groups`, `ext_is_suspended`, `ext_profile`, `handle_login_from_social` | –                            | Accepted and kept, so a migration does not fail. They have no effect.              |

`api_enable_users` defaults to off in AuthHero: a `provisioning_ticket_url` that
asks for directory access should be something the tenant chose.

### 3.2 `user_id`, and how a changed email does not make a duplicate

The default, `google-apps|<email>`, is what migrated users have. It has one
weakness: an email can change and can be given to another person. Google's `sub`
in the id token and the Directory API's user `id` are the same stable number, so
that number, not the email, identifies a person.

Both sign-in and sync resolve a user in this order:

1. **By Google id**, in `scim_external_ids` (connection + external id →
   `user_id`). The row is written on the first sign-in or the first sync,
   whichever comes first.
2. **By computed `user_id`**. If that user exists, belongs to this connection and
   is not mapped to another Google id, it is adopted and the mapping is written.
   This is how migrated users get their mapping.
3. Otherwise a new user is created.

Consequences:

- After an email change the user keeps the old `user_id`, and the `email`
  attribute is updated.
- If an address is given to a new employee, step 2 finds a user that is mapped to
  another Google id. Sign-in is refused and sync reports a user error. The new
  person never gets the old person's account.
- There is no lookup by email and provider for this strategy. It is exact-id
  only, like `samlp`.

The id string itself is built by the shared helper for federated ids
(`helpers/federated-user-id.ts`, arriving with #1919).

## 4. Setup flow (administrator consent)

```text
GET /p/google-apps/{ticket}
  → 302 accounts.google.com  (admin scopes, access_type=offline, prompt=consent,
                              state = single-use code, PKCE)
  → GET /login/callback?code&state
  → checks → tokens stored on the connection → result page
```

The callback is the one that sign-in already uses, so the customer registers one
redirect URI, as in Auth0.

`provisioning_ticket_url` is returned on `google-apps` connections. The ticket is
the connection id. It is not a secret and does not need to be: the link only
starts a consent that has to pass every check below.

### 4.1 Scopes

`openid email profile`, plus

- `https://www.googleapis.com/auth/admin.directory.user.readonly` when
  `api_enable_users` is on;
- `https://www.googleapis.com/auth/admin.directory.group.readonly` and
  `https://www.googleapis.com/auth/admin.directory.group.member.readonly` when
  `api_enable_groups` is on.

### 4.2 Checks

1. `state` is a random code in the `codes` table with its own type, so a sign-in
   state cannot be used here or the other way round. It holds the connection id,
   the tenant and the PKCE verifier. It lives 10 minutes and is used once
   (`codes.consume` is atomic).
2. The connection still exists in that tenant, is `google-apps`, and has the same
   `client_id` and domains as when the flow began.
3. The id token's `hd` and email domain are in the connection's allowed domains.
   An administrator of another company cannot attach their directory.
4. Google granted every scope that was asked for. Google lets a user untick
   scopes.
5. A test call to the Directory API works. An ordinary employee can press
   "Allow", but the API then answers 403. Without this check any employee could
   replace a working consent with a useless one.

### 4.3 Where the tokens live

In the connection options, encrypted by `createEncryptedDataAdapter` like
`client_secret`. Auth0 uses the same three option names. AuthHero differs from
Auth0 on reads: the tokens are **never returned** by the Management API. They are
also in the log redaction list, and tenant export drops connection options
completely.

They are never inherited from a control plane or a parent tenant either, and
neither are the connection's domains: directory access belongs to one tenant.

Access tokens that the sync renews are kept in memory only. Writing them back
would race with an administrator who goes through the setup at the same time.

A `PATCH` that leaves the tokens out keeps them, as with `client_secret`. A
`PATCH` that changes `client_id` or the domains removes them, because the consent
was given for other values. The setup is then incomplete until an administrator
opens the link again.

## 5. Management API

Same paths, bodies, scopes and status codes as Auth0.

| Method and path (under `/api/v2`)                                  | Scope                            | Success |
| ------------------------------------------------------------------ | -------------------------------- | ------- |
| `POST /connections/{id}/directory-provisioning`                    | `create:directory_provisionings` | 201     |
| `GET /connections/{id}/directory-provisioning`                     | `read:directory_provisionings`   | 200     |
| `PATCH /connections/{id}/directory-provisioning`                   | `update:directory_provisionings` | 200     |
| `DELETE /connections/{id}/directory-provisioning`                  | `delete:directory_provisionings` | 204     |
| `GET /connections/{id}/directory-provisioning/default-mapping`     | `read:directory_provisionings`   | 200     |
| `POST /connections/{id}/directory-provisioning/synchronizations`   | `create:directory_provisionings` | 201     |
| `GET /connections/{id}/directory-provisioning/synchronized-groups` | `read:directory_provisionings`   | 200     |
| `POST`, `PUT`, `DELETE` `…/synchronized-groups`                    | `update:directory_provisionings` | 204     |
| `GET /connections-directory-provisionings`                         | `read:directory_provisionings`   | 200     |

- `PUT` replaces the selection, `POST` adds to it (and updates the metadata of a
  group that is already selected), `DELETE` takes groups out of it.
- Lists use `from` and `take` (1–100, default 50) and return `next`. The selected
  groups are ordered by id and can be searched with `q` on `name` and `email`
  (prefix, case-insensitive).
- A configuration can be created, and groups selected, before the administrator
  has consented. Auth0's recordings do this. Only `synchronize_automatically:
true` and a manual sync need a complete setup.

### 5.1 Errors

| Situation                                                     | Status | Message                                                                                                                                               |
| ------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strategy is not `google-apps`                                 | 400    | The connection strategy does not support inbound directory provisioning                                                                               |
| `api_enable_users` is off                                     | 400    | The Google Workspace Users API is not enabled on the connection. Select the Enable Users API option and go through the setup again.                   |
| `synchronize_groups` is not `off`, `api_enable_groups` is off | 400    | The Google Workspace Groups API is not enabled on the connection. Select the Enable Groups API option and go through the setup again.                 |
| No consent                                                    | 400    | The connection cannot be synchronized because setup is incomplete. Please complete the Google Workspace connection administrator setup and try again. |
| Manual sync less than 30 min after the last one finished      | 400    | Connection has been synchronized in the last 30 minutes. Please wait before synchronizing it again.                                                   |
| Manual sync while one is waiting or running                   | 409    | A synchronization has already been requested or is in progress for the connection                                                                     |
| Configuration exists                                          | 409    | Directory provisioning is already enabled on the specified connection                                                                                 |
| No configuration                                              | 404    | Directory provisioning configuration not found                                                                                                        |

### 5.2 Effects on the connection endpoints

While a configuration exists, `PATCH /connections/{id}` refuses (400) to turn off
`api_enable_users`, and refuses to turn off `api_enable_groups` while groups are
synced. For `google-apps`, `map_user_id_to_id`, `name` and `strategy` can never be
changed, because user ids and the link between users and connection depend on
them, and at least one domain is required. Turning off `api_enable_users` removes
the stored consent. Deleting a connection deletes
its configuration, its selected groups and its id mappings.

A connection has either SCIM or directory provisioning. Creating one while the
other exists gives 409, because both keep one external id per user.

A mapping is refused (400, "Invalid mapping provided") if it writes to something
that identifies a user or belongs to AuthHero (`user_id`, `identities`,
`provider`, …), or if it takes `email` from anything but `primaryEmail`, the only
address that Google vouches for.

### 5.3 The `set_user_root_attributes` warning

If it is not `never_on_login`, sign-in and sync both write the same attributes.
The `directory-provisioning` `POST` and `PATCH` responses then carry an HTTP
`Warning` header, and the admin UI shows an alert. The response body stays as in
Auth0.

### 5.4 Scopes and roles

The four scopes are added to `MANAGEMENT_API_SCOPES`. They act on one tenant's
own connections, like the `*:scim_config` scopes, so both the Tenant Admin and
the Tenant Owner role hold them. They are not operator-only.

## 6. Data model

Two new tables and one new column, in kysely and drizzle. All three are tenant
data and exist in tenant shards.

**`directory_provisionings`**, one row per connection: `tenant_id`,
`connection_id` (primary key together), `strategy`, `mapping`,
`synchronize_automatically`, `synchronize_groups`, `settings` (JSON, the Phase 2
options), `created_at`, `updated_at`, the three `last_synchronization_*` fields,
and the run state: `next_synchronization_at`, `synchronization_id`,
`lease_token`, `lease_expires_at`, `sync_state` (JSON checkpoint).

The run state is in the same row on purpose. Only one sync per connection may be
active, so "start a sync" is one conditional `UPDATE` of one row, which is atomic
on D1 and MySQL without a transaction. `tenant_operations` already has leases and
checkpoints, but that table lives in the control plane only. Tenant shards do not
have it, and directory sync has to work there.

**`directory_synchronized_groups`**: `tenant_id`, `connection_id`, `group_id`
(primary key together), `name`, `email`, `direct_members_count`. It cannot be a
JSON column in the first table: it is paged, searched and changed one group at a
time, and Workspace allows many thousands of groups.

**`scim_external_ids.status`** (nullable): `active`, `suspended` or `deleted`, as
the sync last saw the user. `NULL` for SCIM. The existing table already maps
(connection, external id) to a user, which is exactly what §3.2 needs, so there
is no third table. The column tells the sync whether **it** blocked the user
(§7.3).

**`groups.name`** becomes 150 characters (§8).

Migration order: the columns and tables are additive and can be deployed before
the code. `groups.name` is only widened.

## 7. Sync

### 7.1 Who runs it

AuthHero has no scheduler. Hosts already call `runRetention` and the outbox relay
from their own cron, and directory sync works the same way:

```ts
await runDirectorySync({ config /* same as init() */, env, executionCtx?, tenantId? });
```

A host should call it **every 5 minutes**. A run takes the connections that are
due, works until its time budget (25 s by default) or its write budget (40 by
default) is used, saves its position and returns. Creating a user takes about 18
queries, so 40 writes stay below D1's limit of 1,000 queries per invocation. A
sync without changes takes about one query per 5 users. The next call continues from there. Calling it more often, or twice
at the same time, is safe.

- A Worker in a dispatch namespace gets no `scheduled` events. The control plane
  has to run the sync with the tenant's own database, as it does for retention.
- A manual sync starts in the background of the request, so a small directory
  finishes without cron. A large one needs the cron to finish.

User writes have to run the same hooks and outbox events as SCIM writes, and that
code needs a Hono context. `runDirectorySync` therefore sends an internal request
through a small Hono app with the same middleware as the SCIM app. The app is not
mounted on any public route.

### 7.2 Starting, locking, continuing

- **Due** means `synchronize_automatically` is on and `next_synchronization_at`
  has passed, or a manual sync is waiting. `next_synchronization_at` is set to 30
  minutes after the previous sync _finished_.
- **Lock.** A run claims the row with a random `lease_token` and a lease of a few
  minutes, if no valid lease exists. Each checkpoint extends the lease and only
  succeeds if the token still matches. A run that has lost its lease stops.
- **Continue.** The checkpoint holds the phase, the position in it and the
  counts. If Google rejects an old page token, the phase starts again. Every step
  compares before it writes, so repeating work changes nothing.

### 7.3 Users

1. Page through `users.list` (`customer=my_customer`, `projection=full`, 500 per
   page). Users outside the allowed domains are skipped.
2. For each page, load the mappings and users in bulk, compute the mapped
   profile, and write only the users that differ.
3. Page through `users.list` with `showDeleted=true` and deprovision users that
   we have a mapping for.

Creation, update, blocking and session revocation go through the functions that
the SCIM route uses. They are moved out of `routes/scim/index.ts` in a separate
commit without a change in behaviour.

**Suspended** and archived users get `blocked: true` and their sessions are ended. This also
applies when a custom mapping leaves out `suspended → blocked`.

**Unblocking** happens only if the sync was the one that blocked
(`scim_external_ids.status`). With a plain `suspended → blocked` mapping, an
administrator who blocks a user in AuthHero would see the block disappear at the
next sync. This is a deviation from a literal reading of the mapping.

**Deleted** users, and users that were moved out of the allowed domains, are
blocked and their sessions are ended. Only an explicit "deleted" from Google has
this effect, never "missing from a list", so a wrong or empty answer from Google
cannot lock out a company. The cost is Auth0's own limitation: if no sync runs
within 20 days of a deletion, the deletion is never seen. Automatic sync avoids
this.

**Linking.** A synced user has to be the primary account. Built-in linking by
email never makes a synced user secondary, and explicit linking that would do so
is refused. A user who already was secondary when the sync was turned on is
reported as a user error, but is still blocked if suspended.

**Attributes.** AuthHero's standard attributes and `app_metadata.*` /
`user_metadata.*` targets are stored where they belong. Other targets go to the
user's `profileData`. `etag`, `lastLoginTime` and `thumbnailPhotoEtag` change all
the time. They are stored, but a change in only these does not cause a write.

### 7.4 Groups and memberships

1. List all groups (`customer=my_customer`, 200 per page) and keep the wanted
   ones.
2. Find names that occur more than once, ignoring case. None of those groups is
   created or renamed, and the sync is marked failed with the names in the error.
   Groups that were synced earlier still get their memberships updated: otherwise
   somebody could keep a role because of another group's name.
3. Remove groups whose Google group is gone or no longer selected. "Gone" means
   that Google answers 404 for the group itself, not only that it is missing from
   the list, because removing a group also removes its role assignments. A group that
   Google has deleted is also taken out of the selection.
4. Create or rename the rest: `type: "connection"`, `connection_id`,
   `external_id` = the Google group id.
5. For each group, page through `members.list` with
   `includeDerivedMembership=true` and apply the difference.

Members that are not synced users (people outside the company, for example) are
ignored. A member of type `CUSTOMER` means everybody in the company.

A group that already exists in the connection with the same name and without an
`external_id` is adopted, so roles can be assigned before the first sync.

### 7.5 Result, errors, logs

One bad user does not stop the sync. The other users and groups are processed,
and the sync is then marked `failed` with a summary in
`last_synchronization_error`. If Google refuses the credentials the sync fails at
once, with a message that says the administrator has to consent again.

The log events are Auth0's, with Auth0's `details`. AuthHero adds
`details.summary` with the number of users and groups created, updated, blocked,
unblocked and removed, and memberships added and removed. `user_errors` is cut at
100 entries.

Rate limits: 429, 5xx and Google's 403 `rateLimitExceeded` /
`userRateLimitExceeded` / `quotaExceeded` are retried with exponential backoff
and jitter. If Google asks for a longer wait than the time budget allows, the run
saves its position and the next cron call continues.

## 8. Group names

Auth0's `POST /groups` accepts 1–128 printable ASCII characters. AuthHero accepts
printable Unicode from every client, with one rule in adapter-interfaces
(`utils/group-name.ts`). Google names can be longer: Auth0's own selection
endpoint allows 150 characters.

**Decision:** a synced group keeps its Google name, up to 150 characters.

- The sync uses the shared character rule with its own length,
  `SYNCED_GROUP_NAME_MAX_LENGTH`. `POST` and `PATCH /groups` and SCIM keep 128.
  Reads and storage accept 150.
- Names are never transliterated or shortened. Two different names could become
  the same one, and role mappings by name (§10.4) would be hard to understand.
- An empty name, a name longer than 150 characters, and a name with control or
  invisible characters are reported in the sync error. The group is not synced.

## 9. Differences from Auth0

| Difference                                                                 | Why                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Admin tokens are never returned by the Management API                      | A read scope should not give access to a customer's directory |
| `api_enable_users` defaults to `false`                                     | Directory access is opt-in                                    |
| An email that was given to another Google user is refused                  | Prevents account takeover with email-based ids                |
| The sync does not undo a block set by an AuthHero administrator            | See §7.3                                                      |
| Extra checks in the setup flow (admin test call, granted scopes)           | See §4.2                                                      |
| SCIM and directory provisioning exclude each other; mapping restrictions   | See §5.2                                                      |
| `Warning` header; `details.summary` in logs; Phase 2 options and endpoints | Additions. Clients that do not know them are not affected     |
| My Organization API is missing                                             | See §10.9                                                     |

## 10. Phase 2 extensions

All of them are optional fields. Without them the behaviour is Auth0's. They are
stored in `settings`, except the credentials in §10.1, which belong to the
connection.

1. **Service account.** Connection options `auth_method: "admin_consent" |
"service_account"`, `service_account_key` (encrypted, never returned) and
   `service_account_subject` (the administrator to act as). The sync does not
   break when the person who consented leaves.
2. **`nested_groups: "flatten" | "preserve"`.** `preserve` stores direct members
   only and maps Google nesting to AuthHero's parent groups, so inherited roles
   follow the structure. AuthHero allows five levels by default and one parent
   per group; Google allows more of both. A link that does not fit is reported as
   an error, and that group is flattened into its parent instead, so nobody loses
   a membership.
3. **`group_filter`.** A list of `name` or `email` patterns with `*`. New groups
   that match are picked up without a change to the selection. Not regular
   expressions: they come from customers, and JavaScript cannot bound their run
   time.
4. **`group_role_mapping`.** `{ google_group_id | name_pattern, role_id,
organization_id? }`. Roles are assigned when the group is created.
5. **Dry run.** A manual sync with `mode: "dry_run"` computes the difference and
   writes only the result. `GET …/synchronizations/latest` returns it.
6. **`interval_minutes`** (5 or more, default 30). With a shorter interval, the
   wait for a manual sync becomes the same length.
7. **Faster offboarding.** Google push notifications for user changes start a
   sync of the one user concerned. Built last, and the rest does not depend on it.
8. **Source interface.** `listUsers`, `listGroups`, `listMembers`. The engine only
   sees this interface, from Phase 1 on. Table and field names do not mention
   Google.
9. **My Organization API.** AuthHero has no My Organization API (checked
   2026-12-11), so there is nothing to add this to. TODO: when one exists, expose
   Auth0's `/identity-providers/{idp_id}/directory-provisioning` on top of the
   same helpers.

## 11. Tests

The Directory API is a mock with invented people and domains. No test calls
Google. The list in the task description is covered at three levels: adapters
(kysely and drizzle), the engine against the mocked API, and HTTP tests of the
Management API, setup flow and sign-in.
