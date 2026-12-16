---
"@authhero/admin": minor
---

Polish the dashboard for 1.0.

- Destructive actions ask before they run, and singleton pages no longer offer a Delete that fails.
- Lists explain an empty resource and tell a failed load apart from an empty one, with a retry. A search that matches nothing says so and offers to clear the filters, and empty tables in tabs say they have nothing yet. Edit pages show a skeleton while loading, and error toasts carry the server's message.
- Search now works in the roles, APIs, email templates, log streams and flows lists, and lists without filters no longer show a disabled "Add filter" button.
- Long forms, create pages and detail tabs are grouped into sections on their own cards. Every table has the same bordered frame, roomier rows, smaller grey header labels and the ID column first.
- Dates are shown as readable local dates and times instead of ISO timestamps; recent activity such as logs shows relative times, and hovering a date shows the exact moment, including UTC.
- IDs are shown in monospace with a copy button, and labels spell ID, IP, URL and URI in capitals. Create pages use the singular name ("Create application"), and a user's page is headed by their name or email instead of their ID.
- The Team page gets search, paging, an error state and guards against removing yourself or the last member. Tenant settings validate their fields and gain the default application, logout URLs, non-persistent session lifetimes and device flow settings.
- The browser tab names the section of the admin you are in ("Users · AuthHero Admin").
- Custom pages share one header style, and icon buttons and form fields have accessible names.
- List pages have one Export menu (CSV of all matching rows, JSON of the page or selection) instead of separate Export and JSON buttons.
- Titles, sidebar entries, tabs and field labels use sentence case; the first tab is Details and the last Raw JSON on every record page.
- Connections, applications, actions, custom domains and log streams can be filtered (strategy, type, trigger, status).
- The dashboard shows linked stat cards (users, active users, logins, applications) with the change from the previous 30 days, one activity chart with a 7, 30 or 90 day switch, a tenant health checklist, tenant info with Try login, and recent activity in the Logs table. The chart now really loads 90 days.
- A new tenant's dashboard is calmer: the chart and recent activity say there is no activity yet, the applications card counts the tenant's own applications (as Get started does), tenant health calls open items recommended, and the header's Create application stays away while Get started shows. A tenants list that fails to load says so with a retry instead of showing an empty table.
- The Logs table shows each event with a Success, Failed, Warning or Info badge, links the user, and names the application.
- States are coloured badges (green, amber, red, grey); inline messages share one Notice style and toasts are plain cards with a coloured icon.
- Buttons follow one rule: black for the main action (Create on every list), white for the rest, solid red only to confirm a delete. View switches (Form/JSON, Table/JSON, Light/Dark) are one small pill switch.
- Every record page has the same header: its name (the same as its breadcrumb), its badges beside it, and one line with ID, created and updated.
- Removing a row (members, grants, scopes, routes, permissions, organizations, identities) always asks the same way and reports the server's error.
- Selects show "Select…" when nothing is chosen.
