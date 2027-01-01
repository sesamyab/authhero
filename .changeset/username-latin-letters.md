---
"authhero": patch
---

The `ensure-username` hook writes `ø`, `æ`, `œ`, `ß`, `ł`, `đ`, `ð`, `þ` and `ı` as plain letters (`o`, `ae`, `oe`, `ss`, `l`, `d`, `d`, `th`, `i`) instead of replacing them with hyphens: `Bjørn Strauß` now gets `bjorn-strauss`. Users who already have a username keep it.

- With the drizzle adapter the hook now also finds the linked username account a user already has, so it does not try to create another one.
- When the database refuses a name that looked free, the hook tries the next one: first the next numbers, then the next candidate from the profile, and last a random suffix. Before, such a user could be left without a username, and a login could fail with `ensureUsername()` as a code hook.
- Before it picks another name, the hook checks again whether the user has got a username from another login at the same time.
