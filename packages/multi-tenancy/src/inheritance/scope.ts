import type { ConfigScope } from "authhero";
import type { ConfigEntity } from "./types";

export type ScopedRow = {
  scope?: ConfigScope | null;
  is_system?: boolean;
  metadata?: unknown;
};

/** The flag that shared a hook before hooks had a `scope`. */
function hasInheritableFlag(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    "inheritable" in metadata &&
    metadata.inheritable === true
  );
}

/**
 * Scope of a row. An explicit `scope` wins. Unset falls back to what
 * read-time inheritance did for that entity before rows had a scope, so rows
 * nobody has annotated behave as before.
 *
 * For hooks this is the only rule: read-time inheritance, the control-plane
 * defaults projection and the config sync all decide with it.
 */
export function effectiveScope(
  entity: ConfigEntity,
  row: ScopedRow,
): ConfigScope {
  if (row.scope) return row.scope;
  switch (entity) {
    case "connection":
    case "emailProvider":
    // Read-time inheritance falls back to the control plane's branding and
    // theme field by field.
    case "branding":
    case "theme":
      return "shared";
    case "resourceServer":
    case "action":
      return row.is_system ? "shared" : "local";
    case "hook":
      return hasInheritableFlag(row.metadata) ? "shared" : "local";
    default:
      return "local";
  }
}

/** Whether tenants below the one that owns this hook run it. */
export function isInheritableHook(hook: ScopedRow): boolean {
  return effectiveScope("hook", hook) !== "local";
}
