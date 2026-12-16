import { stripNulls } from "./strip-nulls";

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Prepares an edited connection for PATCH.
 *
 * A switch that the stored connection has no value for shows as off. Saving it
 * as `false` would override what a tenant's connection inherits from the control
 * plane, so it stays out of the options until it is turned on.
 */
export function transformConnection(
  data: unknown,
  context?: { previousData?: unknown },
): unknown {
  const out = stripNulls(data);
  const previous = context?.previousData;
  const stored =
    isObject(previous) && isObject(previous.options)
      ? previous.options.hrd_skip_plus_addresses
      : undefined;

  if (
    stored == null &&
    isObject(out) &&
    isObject(out.options) &&
    out.options.hrd_skip_plus_addresses === false
  ) {
    delete out.options.hrd_skip_plus_addresses;
  }
  return out;
}
