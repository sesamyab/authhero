export type RowScope = "local" | "shared" | "platform";

interface ScopedHook {
  scope?: string | null;
  metadata?: unknown;
}

const isScope = (value: unknown): value is RowScope =>
  value === "local" || value === "shared" || value === "platform";

/**
 * Who runs a hook, by the same rule as the server: `scope` wins, and a hook
 * without one is shared when it has the older `metadata.inheritable` flag.
 */
export function hookScope(hook: ScopedHook | undefined): RowScope {
  if (isScope(hook?.scope)) return hook.scope;
  const metadata = hook?.metadata;
  return !!metadata &&
    typeof metadata === "object" &&
    "inheritable" in metadata &&
    metadata.inheritable === true
    ? "shared"
    : "local";
}

/**
 * Drops the older `metadata.inheritable` flag from a hook that has a scope, so
 * the two never disagree. A hook without a scope is sent as it is: saving an
 * old hook without touching the setting must not change who runs it.
 */
export function withoutStaleInheritable(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const { metadata } = data;
  if (!isScope(data.scope) || !metadata || typeof metadata !== "object") {
    return data;
  }
  return {
    ...data,
    metadata: Object.fromEntries(
      Object.entries(metadata).filter(([key]) => key !== "inheritable"),
    ),
  };
}
