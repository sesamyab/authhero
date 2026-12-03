---
"authhero": patch
---

Refresh-token rotation no longer rebinds the token to the `organization` requested on that exchange. The rotated token keeps its original organization binding, so a client that shares one refresh token across organizations (like the admin UI) gets an unscoped token again when it leaves out `organization`, instead of one pinned to the last organization it asked for. This fixes the admin tenant picker sometimes showing only the tenants the user is a member of.
