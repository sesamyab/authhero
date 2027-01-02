---
title: SCIM Inbound Provisioning
description: Provision and deprovision users and groups into AuthHero from an upstream identity provider (Okta, Microsoft Entra ID) over SCIM 2.0, attached to an enterprise connection.
---

# SCIM Inbound Provisioning

AuthHero implements a **SCIM 2.0 server** so an upstream identity provider (Okta, Microsoft Entra ID, OneLogin, …) can provision, update, and deprovision users and groups into an AuthHero tenant automatically. This follows the Auth0 model: SCIM is **inbound provisioning attached to an enterprise connection**, authenticated with a dedicated bearer token and configured through the Management API.

- **Users and groups.** `/Users` and `/Groups` are supported. Groups provisioned over SCIM are [user groups](../security/rbac.md) of type `connection`; roles assigned to a group reach its members' tokens.
- **Per connection.** Each connection has its own SCIM endpoint and its own tokens.
- **Standard pipeline.** Provisioned users flow through the normal user pipeline, so hooks and the outbox fire exactly as they do for any other user write.

## The SCIM endpoint

Each connection exposes a SCIM base URL:

```text
https://{your-tenant-domain}/scim/v2/connections/{connection_id}
```

Requests authenticate with a per-connection bearer token:

```text
Authorization: Bearer {scim-token}
```

The token is bound to a single connection — a token minted for one connection cannot provision another.

## Enabling SCIM on a connection

SCIM is configured through the Management API. All routes are guarded by the `*:scim_config` and `*:scim_token` scopes.

### 1. Create the SCIM configuration

```http
POST /api/v2/connections/{connection_id}/scim-configuration
Content-Type: application/json

{
  "user_id_attribute": "userName",
  "mapping": []
}
```

Both fields are optional. Omitting `mapping` applies the default mapping (below), and omitting `user_id_attribute` applies the default for the connection's strategy (see [User ids](#user-ids)). A `mapping` that the SCIM endpoint could not apply safely is refused with a `400` (see [Custom mappings](#custom-mappings)).

Other configuration routes:

| Method   | Path                                                          | Description                                                    |
| -------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET`    | `/api/v2/connections/{id}/scim-configuration`                 | Read the configuration                                         |
| `PATCH`  | `/api/v2/connections/{id}/scim-configuration`                 | Update `user_id_attribute` / `mapping`                         |
| `DELETE` | `/api/v2/connections/{id}/scim-configuration`                 | Remove SCIM (also deletes its tokens)                          |
| `GET`    | `/api/v2/connections/{id}/scim-configuration/default-mapping` | The default mapping and `user_id_attribute` for the connection |

### 2. Mint a SCIM token

```http
POST /api/v2/connections/{connection_id}/scim-configuration/tokens
Content-Type: application/json

{ "scopes": [], "valid_until": "2027-01-01T00:00:00Z" }
```

The response contains the raw `token` **once** — it is stored only as a hash and cannot be retrieved later. Copy it into your IdP's SCIM configuration.

`scopes` restricts what the token may do: `get:users`, `post:users`, `put:users`, `patch:users`, `delete:users`, and the same verbs for groups (`get:groups`, `post:groups`, `put:groups`, `patch:groups`, `delete:groups`). A `POST /Users/.search` counts as `get:users` and a `POST /Groups/.search` as `get:groups`. A token minted **without** scopes may perform every supported operation; a scoped token gets a `403` for anything it was not granted. Tokens are deleted through the connection they belong to.

| Method   | Path                                    | Description                            |
| -------- | --------------------------------------- | -------------------------------------- |
| `GET`    | `/scim-configuration/tokens`            | List token metadata (never the secret) |
| `POST`   | `/scim-configuration/tokens`            | Mint a token (raw value returned once) |
| `DELETE` | `/scim-configuration/tokens/{token_id}` | Revoke a token                         |

## User ids

A provisioned user gets the `user_id` that a login on the same connection would give them, so their first login finds the provisioned user along with their groups, roles and blocked state. The id is built from the SCIM attribute named by `user_id_attribute`:

| Strategy                 | `user_id`                                | Default `user_id_attribute` |
| ------------------------ | ---------------------------------------- | --------------------------- |
| `samlp`                  | `samlp\|{connection name}\|{value}`      | `userName`                  |
| `oidc`, `okta`, `oauth2` | `{strategy}\|{connection name}\|{value}` | `externalId`                |
| Others (`waad`)          | `{strategy}\|{value}`                    | `externalId`                |

These are the ids logins create, as in Auth0 (see [User ID formats](/entities/identity/users#user-id-formats)). A value that itself starts with `{connection name}|` is still prefixed, as at login.

The attribute must carry the same value the identity provider sends at login: the NameID for SAML, the `sub` claim for OIDC. The value is used exactly as it was sent. `Alice@Example.com` keeps its case in the id, while the stored email is lowercased, so the identity provider must use the same spelling in SCIM and at login.

`user_id_attribute` can be a top-level attribute (`userName`, `externalId`), a dotted path (`name.givenName`) or a filtered value (`emails[primary eq true].value`).

- **The value is required.** A `POST /Users` without it, or with an empty or non-string value, is answered `400` with `scimType: invalidValue`. The same goes for a value that makes the id longer than 191 characters, the most that roles and permissions can refer to on MySQL.
- **The id is unique in the tenant.** When a user with that id already exists, the answer is `409` with `scimType: uniqueness`.
- **Users from before the connection was part of the id count too.** On `oidc`, `okta` and `oauth2` connections, users created before their ids included the connection keep `{strategy}|{value}`, and logins still find them by it. When a user of the same connection has that id, `POST /Users` is answered `409` with `scimType: uniqueness` instead of creating a second user.
- **The id never changes.** It is set when the user is created. A later `PUT` or `PATCH` can change `userName` or `externalId`, but the `user_id` stays. If the change also changes what the identity provider sends at login, delete the user and provision them again.
- **URL-encode it.** The id contains `|` and often `@` or `/`. `meta.location` and the `Location` header are encoded, and a client that builds the URL itself must encode the id too: `/Users/samlp%7Ccorp%7Calice%40example.com`.

### SAML connections with a custom id attribute

When the connection takes the user id from an assertion attribute instead of the NameID, through `options.user_id_attribute` or `options.fieldsMap.user_id`, the SCIM `user_id_attribute` must name the SCIM attribute that holds the same value. For example, if logins use an employee number, map it to `externalId` in the identity provider and set the SCIM `user_id_attribute` to `externalId`. AuthHero doesn't check this: with a mismatch, users are provisioned but their login creates a second user.

### Users provisioned by earlier versions

Earlier versions gave provisioned users a random id. Those users keep it, and on SAML connections a login still doesn't match them. Run the upgrade while no identity provider is provisioning, so that no more of them are created. To get matching ids, delete the users and let the identity provider provision them again. That also removes their groups, roles and metadata.

Earlier versions also stored `externalId` as the `user_id_attribute` of every configuration. The upgrade changes it to `userName` for SAML connections, but only in tenants that have no SAML users at all. If you chose `externalId` on purpose and it was changed, set it back before the identity provider provisions anyone, since users keep the id they were created with:

```http
PATCH /api/v2/connections/{connection_id}/scim-configuration
Content-Type: application/json

{ "user_id_attribute": "externalId" }
```

In a tenant that has SAML users, nothing is changed, because a connection can have users that no longer carry its name. Check there which value matches the NameID, and change the attribute yourself if needed. It only affects users provisioned from then on.

## Supported SCIM operations

| Method   | Path                                                   | Notes                                                                                                             |
| -------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/Users`                                               | List; supports `filter`, `startIndex` (1-based), `count` (clamped to 200, the advertised `filter.maxResults`)     |
| `POST`   | `/Users`                                               | Create (`400` without the [`user_id_attribute`](#user-ids) value, `409` with `scimType: uniqueness` on duplicate) |
| `POST`   | `/Users/.search`                                       | Filter-based search (filter in the request body)                                                                  |
| `GET`    | `/Users/{id}`                                          | `{id}` is the AuthHero `user_id`, URL-encoded                                                                     |
| `PUT`    | `/Users/{id}`                                          | Full replace                                                                                                      |
| `PATCH`  | `/Users/{id}`                                          | Partial update (RFC 7644 PatchOp)                                                                                 |
| `DELETE` | `/Users/{id}`                                          | Hard delete (see below)                                                                                           |
| `GET`    | `/Groups`                                              | List; supports `filter`, `startIndex`, `count` and `excludedAttributes=members`                                   |
| `POST`   | `/Groups`                                              | Create (`409` with `scimType: uniqueness` on a duplicate `displayName` or `externalId`)                           |
| `POST`   | `/Groups/.search`                                      | Filter-based search (filter in the request body)                                                                  |
| `GET`    | `/Groups/{id}`                                         | `{id}` is the AuthHero group id (`grp_…`)                                                                         |
| `PUT`    | `/Groups/{id}`                                         | Replace the name, externalId and member set                                                                       |
| `PATCH`  | `/Groups/{id}`                                         | Rename and add/remove members (RFC 7644 PatchOp); answers `204`                                                   |
| `DELETE` | `/Groups/{id}`                                         | Delete the group, its memberships and its role assignments                                                        |
| `GET`    | `/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` | Discovery documents                                                                                               |

### Filtering

The `filter` parameter supports the operators Okta and Entra use for provisioning: `eq` combined with `and` / `or` and parentheses. The common lookup-before-create case — `userName eq "..."` or `externalId eq "..."` — resolves with a targeted query and works at any connection size. Unsupported operators return a SCIM `501` with `scimType: invalidFilter`.

```http
GET /Users?filter=userName eq "alice@example.com"
```

A filter answer is always evaluated over the connection's **complete** user set: any other filter shape is evaluated in memory, so if the connection holds more than 1,000 users the request fails with a SCIM `400` and `scimType: tooMany` rather than reporting a user past that boundary as absent (which a provisioning client would read as "create a duplicate"). Narrow such a filter to `userName` or `externalId`.

### PATCH

`add`, `replace`, and `remove` are supported, including pathless value merges, dotted paths (`name.givenName`), value-filtered multi-valued paths (`emails[type eq "work"].value`) and schema-qualified paths (`urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department`). Microsoft Entra's deactivation PATCH is handled, including the string `"False"` some versions send:

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  "Operations": [{ "op": "replace", "path": "active", "value": false }]
}
```

## Groups

A SCIM group is stored as an AuthHero group with `type: "connection"` and the connection's id. The group's `displayName` is its `name`, unique within the connection, and `externalId` is stored on the group. A `displayName` is 1–128 printable Unicode characters, so `Säljare` or `営業` is provisioned as sent, and it is returned exactly as sent, never trimmed or normalized. Control characters, line breaks, bidi controls, invisible format characters and unpaired surrogates are rejected with `400` and `scimType: invalidValue`; see [group names](./user-groups.md#group-names) for the full rule. Auth0 accepts only printable ASCII, so a group with another name cannot be moved to Auth0 as it is. Groups created through the Management API (`type: "tenant"`) and groups of other connections are invisible to a connection's SCIM endpoint. Roles are not part of SCIM: assign them to the group through the Management API or the admin UI, and they reach the members' tokens.

Only **user members** are supported, and only users of the same connection: a member of any other `type` (a nested group) or a user of another connection is rejected with `400` and `scimType: invalidValue`.

The `filter` on `/Groups` supports `displayName eq "..."` and `externalId eq "..."` as targeted lookups, matching the exact spelling (non-ASCII characters may be sent as UTF-8 or as JSON `\uXXXX` escapes); other filters are evaluated in memory over at most 1,000 groups, as for users, but compare group values exactly, as the targeted lookups do.

### Membership changes

Group PATCH accepts what Okta and Entra send:

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  "Operations": [
    { "op": "add", "path": "members", "value": [{ "value": "oidc|alice" }] },
    { "op": "remove", "path": "members[value eq \"oidc|bob\"]" },
    { "op": "Remove", "path": "members", "value": [{ "value": "oidc|carol" }] },
    { "op": "replace", "path": "displayName", "value": "Engineering" }
  ]
}
```

A `remove` on `members` without a value removes every member; a `replace` on `members` sets the exact member set. Membership changes are idempotent: adding a member twice, or removing a user who is not a member, is a no-op.

Up to 100 membership changes per request are applied before the response. Larger changes — a `PUT` with thousands of members, or the first `POST` of a big group — are **staged** as a durable `scim_group_members` tenant operation with one row per change, and applied in the background in chunks of 50. Changes to one group are always applied in the order they were accepted: while a group has staged changes outstanding, later changes are queued behind them, and a full replacement (`PUT`, or `replace`/`remove` on `members`) cancels what is still queued, since it defines the whole member set. A replacement that is rejected (for example, a member who is not on the connection) cancels nothing; whether it is applied in the request or staged is decided before anything is cancelled. Before reading the member set, a replacement waits for any chunk that is still being written; if one is still running after 10 seconds, the request is answered `503` and the client should retry. The retry waits for that same chunk: a cancelled operation stays outstanding until nothing is writing it. In a staged change, a user who is not on the connection is recorded as a failed row instead of failing the request. A rejected `POST`, `PUT` or `PATCH` changes nothing: the members are checked before the group's name or external id is written, and an inline change writes the group's attributes and its members in one atomic write (a single batch on Cloudflare D1). If a large `POST` cannot stage its members, the group it created is removed again, so the client can retry the same request. A large `PUT` or `PATCH` stages its job held, writes the new name or external id, and only then lets the job run: a failed staging leaves the attributes unchanged, and a failed attribute write (for example a `409`) leaves no job behind. Once the attributes are written the request succeeds: if the job cannot be released right away, the next background pass finds the new attributes on the group and releases it. A later `PUT` or `PATCH` that changes the name or external id first releases any such job (it fails, writing nothing, if it cannot), so a rename does not erase the evidence. Name and external id writes are compare-and-set: when another request renamed the group in the meantime, the write re-reads the group, releases any job whose attributes it now has, and tries again (`503` if the group keeps changing). A held job whose attributes never reach the group fails after the staging timeout (5 minutes). A group deleted while an update is being written is a `404`, and gets no members.

Staged changes start right away, but a request that ends before they finish leaves the rest to a resume sweep. Wire `resumeScimGroupMemberships` to a scheduled handler next to `runRetention`:

```ts
import { resumeScimGroupMemberships, runRetention } from "authhero";

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(resumeScimGroupMemberships(dataAdapter));
    ctx.waitUntil(runRetention({ dataAdapter }));
  },
};
```

`runRetention` removes finished operations after 24 hours (the `usersImportRetentionHours` setting). A deployment whose adapter has no `tenantOperations` applies every change before the response.

## Attribute mapping

The SCIM resource `id` is always the AuthHero `user_id` (see [User ids](#user-ids)). The IdP-assigned `externalId` is stored per connection and is used for lookups. The default mapping mirrors Auth0's:

| SCIM attribute                  | AuthHero field                                   |
| ------------------------------- | ------------------------------------------------ |
| `userName`                      | `email` (or `username` when it isn't an address) |
| `emails[primary eq true].value` | `email`                                          |
| `name.givenName`                | `given_name`                                     |
| `name.familyName`               | `family_name`                                    |
| `displayName`                   | `name`                                           |
| `active`                        | inverse of `blocked`                             |
| `externalId`                    | stored per connection                            |

A configuration whose `mapping` is empty or equal to the default uses exactly this behaviour.

### Custom mappings

A connection's `mapping` replaces the default. Each entry maps one SCIM attribute (`scim`) to one user field (`auth0`), in Auth0's format:

```json
{
  "mapping": [
    { "scim": "userName", "auth0": "username" },
    { "scim": "emails[type eq \"work\"].value", "auth0": "email" },
    { "scim": "name.givenName", "auth0": "given_name" },
    { "scim": "name.familyName", "auth0": "family_name" },
    { "scim": "title", "auth0": "app_metadata.title" },
    {
      "scim": "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department",
      "auth0": "app_metadata.department"
    },
    { "scim": "roles", "auth0": "app_metadata.roles" },
    { "scim": "active", "auth0": "blocked" }
  ]
}
```

**SCIM attributes** are the core User attributes of RFC 7643 §4.1 and the enterprise extension (§4.3):

- a simple attribute (`userName`, `displayName`, `title`, `preferredLanguage`, …) or a sub-attribute of a complex one (`name.givenName`, `…:User:manager.value`);
- one element of a multi-valued attribute, selected with an `eq` filter: `emails[type eq "work"].value`, `phoneNumbers[primary eq true].value`, `addresses[type eq "work"].locality`. `emails[primary eq true].value` falls back to the first email when none is flagged primary;
- a whole complex or multi-valued attribute (`roles`, `name`), into `app_metadata` or `user_metadata` only;
- extension attributes in the RFC 7644 form `urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:<attribute>`.

`id`, `meta`, `schemas`, `password` and `groups` cannot be mapped. Each SCIM attribute can appear once.

**User fields** are the root profile fields `email`, `username`, `phone_number`, `given_name`, `family_name`, `middle_name`, `name`, `nickname`, `preferred_username`, `picture`, `profile`, `website`, `gender`, `birthdate`, `zoneinfo` and `locale`, `blocked` (only from `active`), or a path inside `app_metadata` or `user_metadata` (up to five levels, keys of letters, digits, `_` and `-`). Identity and internal fields (`user_id`, `connection`, `provider`, `is_social`, `linked_to`, `email_verified`, `identities`, …) can never be written. Several SCIM attributes may fill the same field; when more than one carries a value, the later entry wins.

How a mapping is applied:

- **Unmapped attributes** are ignored in requests and left out of responses. A filter on an attribute the mapping does not expose returns `400` with `scimType: invalidFilter` instead of an empty result.
- **Reads** project the user back through the same mapping, so a `GET` after a write shows the values written. Extension attributes appear under their schema URN, which is then listed in `schemas`.
- **`active` and `externalId`** always keep their built-in handling, whether or not they are mapped: `active: false` blocks the user, and `externalId` is stored per connection for lookups (mapping it copies the value into the target field as well).
- **`userName`** must be mapped. `userName eq "…"` filters and the uniqueness check on create use the mapped field: a targeted query for `email` or `username`, and an in-memory comparison for any other field, which is refused with `tooMany` on connections of more than 1,000 users. Mapped to `email`, a `userName` that is not an address is stored as `username`, as in the default.
- **`PUT` and `POST`** write the mapped attributes the body carries; an attribute the body leaves out is left as it is. A `PATCH` writes only what its operations changed, and an attribute it removes clears its field (a metadata key is deleted, a root field is emptied). The user's `email` and `username` cannot be removed (`400`, `scimType: mutability`).
- **Values** must fit the field: root fields take strings, `email` must be an address and `username` must not contain `@` (`400`, `scimType: invalidValue`). Metadata fields take any JSON value and are merged into the existing `app_metadata` / `user_metadata`.
- **Email changes** go through the same user update as everywhere else, so the existing rules for email verification and automatic account linking apply unchanged.

Differences from Auth0: AuthHero lets several SCIM attributes fill one field (its default does this for `email`), always applies `active` ↔ `blocked` and the `externalId` lookup even when a mapping leaves them out, requires `userName` to be mapped, and only accepts the core and enterprise schemas.

### Deactivation (`active: false`)

Setting `active: false` (via `PUT` or `PATCH`) **blocks** the AuthHero user and **revokes their sessions and refresh tokens**, matching Auth0. A blocked user cannot log in or refresh tokens. Setting `active: true` again unblocks them — provisioning never hard-deletes on deactivation, so the reactivation path Entra expects is preserved.

A user linked to another account signs in as that account, so the sessions and refresh tokens of those sign-ins belong to it. Deactivating or deleting the linked identity also ends the sign-ins made with it: the account's sessions and refresh tokens that came through the identity's connection are revoked, while its sign-ins through other connections stay.

`DELETE /Users/{id}` is different and irreversible: it revokes the user's sessions and then removes the user record and its `externalId` mapping outright. Accounts linked to the user are removed with it, while deleting a linked identity leaves the account it is linked to in place. There is no reactivation after a delete; deactivate with `active: false` if the user may come back.

## Setting up SCIM in the admin UI

SAML, OIDC, Okta Workforce and Entra connections have a **Provisioning** tab that does the same as the routes above.

- **Turn on SCIM** creates the configuration with the server's defaults. **Turn off** deletes the configuration and all of its tokens, after a confirmation. Users and groups the IdP already provisioned stay, with their roles: they are not deleted or blocked and can still sign in. From then on, people the IdP removes or deactivates keep their access until you block or delete them here. Turning SCIM on again starts from the defaults and needs a new token.
- **SCIM endpoint** shows the base URL to give the IdP, with a copy button. A ready custom domain is listed first, since it is what the tenant's users already see; otherwise the tenant's own host. An IdP can't send the `tenant-id` header, so the URL has to name the tenant by its host. When the admin reaches the tenant only through a shared API host on a server with several tenants, the tab says so instead of offering a URL that would not reach the tenant.
- **Tokens** are created with a lifetime (30 days to 1 year, a date, or no expiry) and either all operations or a chosen set of scopes. The secret is shown once, in the dialog, with a copy button; it is never stored in the admin's cache, the URL or a notification, and closing the dialog drops it. The list shows each token's operations, creation, last use and expiry. **Revoke** asks for confirmation; the IdP's next request with that token gets a `401`.
- **Settings** edits `user_id_attribute` and the stored `mapping`, with **Reset to default** filling in the server's default mapping (read from `/default-mapping`, so the admin never assumes a default of its own). Changing `user_id_attribute` after users have been provisioned does not change their existing ids, so the IdP's next update may not find them. On a SAML connection, the attribute must carry the same value as the one the login uses as the user id (the connection's `user_id_attribute`, else `fieldsMap.user_id`, else the `NameID`), or a login creates a second user.

A connection inherited from a parent tenant shows its provisioning read-only when the parent allows no changes, and the Management API refuses changes to its SCIM configuration and tokens the same way (`403`), as it does for a system connection; reading them is still allowed. SCIM settings and tokens are not synced from the parent; each tenant has its own.

Without the `read:scim_config` (or `read:scim_token`) scope the tab names the missing scope, and on a server without SCIM it says SCIM is not available.

## Configuring your IdP

- **Microsoft Entra ID** — in the enterprise application's _Provisioning_ settings, set the Tenant URL to the SCIM base URL above and the Secret Token to a minted SCIM token. Validate with the [Entra SCIM Validator](https://scimvalidator.microsoft.com/).
- **Okta** — enable provisioning on the app integration, set the SCIM connector base URL and the OAuth bearer token, and run Okta's SCIM spec tests.

SCIM can only be enabled on enterprise-strategy connections (SAML, OIDC, Okta Workforce, Entra) — the same set Auth0 gates SCIM to. For Google Workspace, use [directory sync](./directory-sync.md): Google can't push groups over SCIM.

## Audit logging

Every successful SCIM operation writes a `Successful SCIM Operation` (`sscim`) audit log entry, tagged with the connection and the affected user, so provisioning activity appears alongside the rest of the tenant's audit trail.

## Limitations

- **Entra ID (`waad`) ids usually don't match a login.** AuthHero builds the login id from the ID token's `sub`, which Entra makes unique per application, while Entra's SCIM client normally sends the user's object id as `externalId`. The provisioned user is then `waad|{object id}` and the login looks for `waad|{sub}`. The two are only connected through the email, and only when the connection's Realms names one directory (see [Microsoft Entra ID](/entities/configuration/connections#microsoft-entra-id)): the login then finds the provisioned user when both carry the same address. Otherwise, or when the addresses differ, the login creates a second user.
- **User ids that differ only in case or accents are the same id on MySQL.** The `user_id` column uses MySQL's default case- and accent-insensitive collation, so `samlp|corp|Alice` and `samlp|corp|alice` can't both exist there, and the second one is answered `409`. SQLite and D1 compare ids exactly.
- **SCIM groups hold users only.** SCIM can't nest groups. A connection group can still be nested in a tenant group through the Management API, see [Nested groups](./user-groups.md#nested-groups).
- **A `PUT /Groups/{id}` without `members` leaves the members unchanged** instead of clearing them, so a client that renames a group cannot empty it by accident. Send `"members": []` to clear it. `externalId` cannot be removed from a group, only replaced.
- **Staged membership changes are eventually consistent.** Until a staged change has been applied, `GET /Groups/{id}` shows the members as they currently are.
- **`PUT` replaces the attributes it carries.** Attributes omitted from a `PUT` body are left as they are rather than being emptied. With the default mapping, attributes cleared with a `remove` PATCH op are left as they are too; a [custom mapping](#custom-mappings) clears them.
- Filters other than a single `userName`/`externalId` equality are evaluated in memory and are refused with `400` / `tooMany` on connections holding more than 1,000 users (see [Filtering](#filtering)).
