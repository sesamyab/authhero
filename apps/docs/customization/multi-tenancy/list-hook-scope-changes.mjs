#!/usr/bin/env node
/**
 * Lists the control plane hooks whose behaviour changes when `scope` becomes
 * the setting that decides which tenants run a hook. Read-only: it only sends
 * GET requests, and works against the version you run today.
 *
 *   AUTHHERO_URL=https://auth.example.com \
 *   AUTHHERO_TOKEN=<management token of the control plane> \
 *   CONTROL_PLANE_TENANT_ID=<tenant id> \
 *   node list-hook-scope-changes.mjs
 *
 * The token needs `read:hooks` and `read:actions`.
 */
const { AUTHHERO_URL, AUTHHERO_TOKEN, CONTROL_PLANE_TENANT_ID } = process.env;
if (!AUTHHERO_URL || !AUTHHERO_TOKEN || !CONTROL_PLANE_TENANT_ID) {
  console.error(
    "Set AUTHHERO_URL, AUTHHERO_TOKEN and CONTROL_PLANE_TENANT_ID.",
  );
  process.exit(1);
}

async function get(path) {
  const response = await fetch(new URL(`/api/v2${path}`, AUTHHERO_URL), {
    headers: {
      authorization: `Bearer ${AUTHHERO_TOKEN}`,
      "tenant-id": CONTROL_PLANE_TENANT_ID,
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`GET ${path}: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

const hooks = [];
for (let page = 0; ; page++) {
  const batch = await get(`/hooks?page=${page}&per_page=100`);
  if (!Array.isArray(batch)) throw new Error("GET /hooks returned no list");
  hooks.push(...batch);
  if (batch.length < 100) break;
}

const before = (hook) => hook.metadata?.inheritable === true;
const after = (hook) => (hook.scope ? hook.scope !== "local" : before(hook));

const unsharedAction = [];
for (const hook of hooks.filter((h) => after(h) && h.code_id)) {
  const action = await get(
    `/actions/actions/${encodeURIComponent(hook.code_id)}`,
  );
  // No action: the hook runs hook code, which is copied along with the hook.
  if (!action) continue;
  const shared = action.scope ? action.scope !== "local" : action.is_system;
  if (!shared) unsharedAction.push(hook);
}

function print(title, rows) {
  console.log(`\n${title}: ${rows.length}`);
  for (const hook of rows) {
    const runs =
      hook.code_id ??
      hook.url ??
      hook.form_id ??
      hook.template_id ??
      hook.page_id;
    console.log(
      `  ${hook.hook_id}  ${hook.trigger_id}  ${runs}  ` +
        `scope=${hook.scope ?? "unset"} ` +
        `inheritable=${hook.metadata?.inheritable ?? "unset"}` +
        `${hook.enabled ? "" : "  (disabled)"}`,
    );
  }
}

console.log(`${hooks.length} hooks on ${CONTROL_PLANE_TENANT_ID}`);
print(
  "START: tenants on inherit-on-read begin to run these",
  hooks.filter((hook) => !before(hook) && after(hook)),
);
print(
  "STOP: tenants on inherit-on-read no longer run these",
  hooks.filter((hook) => before(hook) && !after(hook)),
);
print(
  "START, code hooks: already shared, but their code was not found on tenants on inherit-on-read",
  hooks.filter((hook) => before(hook) && after(hook) && hook.code_id),
);
print(
  "START, synced tenants: the hook is shared but its action is not, so the action was never copied. The next sync brings it",
  unsharedAction,
);
