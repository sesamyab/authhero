---
"authhero": patch
"@authhero/kysely-adapter": patch
"@authhero/drizzle": patch
---

Tenant members: list a team's invitations by filtering on `organization_id` in the query instead of reading the first 100 control-plane invites and filtering afterwards, so a team's invites no longer disappear once the control-plane tenant holds more than a page. The duplicate-invite check for team-change requests now looks through every page. A missing invitation client id is now a 501 that says what to configure, also when a WFP shard calls through the control plane. The kysely and drizzle `invites.list` now apply `q` to offset (`page`/`per_page`) paging, not only to `from`/`take`.
