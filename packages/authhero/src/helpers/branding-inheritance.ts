import type {
  Branding,
  DataAdapters,
  Theme,
  UniversalLoginTemplate,
} from "@authhero/adapter-interfaces";

type Obj = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUnset = (value: unknown) =>
  value === undefined || value === null || value === "";

function mergeObjects(parent: Obj, child: Obj): Obj {
  const out: Obj = {};
  for (const key of new Set([...Object.keys(parent), ...Object.keys(child)])) {
    const own = child[key];
    const inherited = parent[key];
    if (isUnset(own)) {
      if (!isUnset(inherited)) out[key] = structuredClone(inherited);
      else if (own !== undefined) out[key] = own;
    } else if (isPlainObject(own) && isPlainObject(inherited)) {
      out[key] = mergeObjects(inherited, own);
    } else {
      out[key] = own;
    }
  }
  return out;
}

/**
 * Merges a tenant's own settings over the ones it inherits, field by field:
 * a field the tenant sets wins, a field it leaves unset (missing, `null` or
 * `""`) comes from the parent. Nested objects merge the same way. Mirrors the
 * merge the multi-tenancy runtime fallback applies to branding (it imports
 * these helpers).
 */
export function mergeInheritedFields<T>(
  parent: T | null | undefined,
  child: T | null | undefined,
): T | null {
  if (!parent) return child ?? null;
  if (!child) return structuredClone(parent);
  if (!isPlainObject(parent) || !isPlainObject(child)) return child;
  return mergeObjects(parent, child) as T;
}

/**
 * Whether a control plane passes its look (branding, theme and universal
 * login template) on to child tenants. On by default; a control plane whose
 * children each have their own look sets `scope: "local"` on its branding,
 * and the children then start from the built-in default.
 */
export function sharesBranding(parentBranding: unknown): boolean {
  return !(isPlainObject(parentBranding) && parentBranding.scope === "local");
}

/**
 * Branding fields a child never inherits. Terms and privacy links point at
 * the control plane's own legal pages, which do not cover a child tenant. The
 * publishing fields (`scope`, `override`, `enforce`) describe how the control
 * plane shares its own row, not a setting of the child.
 */
export const NON_INHERITED_BRANDING_FIELDS = [
  "terms_url",
  "privacy_url",
  "scope",
  "override",
  "enforce",
];

/**
 * Branding fields that belong to a light image: its dark variant, and the
 * powered-by mark's link.
 */
const IMAGE_COMPANIONS = [
  ["favicon_url", "favicon_url_dark"],
  ["powered_by_logo_url", "powered_by_logo_url_dark"],
  ["powered_by_logo_url", "powered_by_logo_link_url"],
] as const;

/**
 * The branding a child tenant renders with: its own fields over the control
 * plane's, field by field, without the fields it never inherits. A dark
 * variant (`favicon_url_dark`, `powered_by_logo_url_dark`) or the powered-by
 * link is only inherited while the child leaves the light image unset;
 * otherwise the child's own image would get the control plane's dark image
 * or link.
 */
export function resolveInheritedBranding<T>(
  parent: T | null | undefined,
  own: T | null | undefined,
): T | null {
  if (!isPlainObject(parent)) return own ?? null;
  const inherited = structuredClone(parent) as Obj;
  for (const field of NON_INHERITED_BRANDING_FIELDS) delete inherited[field];
  for (const [light, companion] of IMAGE_COMPANIONS) {
    if (isPlainObject(own) && !isUnset(own[light])) delete inherited[companion];
  }
  // The SQL adapters return an empty gradient for a row without one; it must
  // not replace the inherited background.
  let ownRow = own;
  if (
    isPlainObject(own) &&
    isPlainObject(own.colors) &&
    own.colors.page_background !== undefined &&
    !isSetPageBackground(own.colors.page_background)
  ) {
    const { page_background: _unset, ...colors } = own.colors;
    ownRow = { ...own, colors } as T;
  }
  return mergeInheritedFields(inherited as T, ownRow);
}

/**
 * `edits` written over `base`, nested, replacing values (an empty string
 * included, which clears the base value). The branding preview applies the
 * form's live edits to the tenant's own branding with it.
 */
export function applyEdits<T>(base: T | null | undefined, edits: unknown): T {
  if (!isPlainObject(edits) || !isPlainObject(base)) {
    return (edits === undefined ? base : edits) as T;
  }
  const out: Obj = { ...base };
  for (const [key, value] of Object.entries(edits)) {
    out[key] = applyEdits(base[key], value);
  }
  return out as T;
}

/**
 * The fields of `next` that differ from `base`, nested; undefined when none
 * do. The branding preview uses it to find the form's live edits.
 */
export function changedFields(base: unknown, next: unknown): unknown {
  if (!isPlainObject(next) || !isPlainObject(base)) {
    return JSON.stringify(base) === JSON.stringify(next) ? undefined : next;
  }
  const out: Obj = {};
  for (const [key, value] of Object.entries(next)) {
    const changed = changedFields(base[key], value);
    if (changed !== undefined) out[key] = changed;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Whether a branding page background is set. The SQL adapters return a
 * gradient object for every branding row, empty (`{}`) when none is stored,
 * so an object counts only when it has a colour.
 */
function isSetPageBackground(value: unknown): boolean {
  if (typeof value === "string") return value !== "";
  return isPlainObject(value) && (!isUnset(value.start) || !isUnset(value.end));
}

const child = (obj: Obj, key: string): Obj => {
  if (!isPlainObject(obj[key])) obj[key] = {};
  return obj[key] as Obj;
};

/**
 * The theme a child tenant renders with. A theme row is inherited whole: a
 * child with its own row keeps it, so its stored values (an empty logo
 * included) are never replaced by the control plane's.
 *
 * A child without a row gets the control plane's theme, except where the
 * child's own branding sets the same thing: the logo, primary colour, page
 * background and font. The theme takes precedence over branding when the page
 * renders, so those values are written into the inherited theme, and the
 * inherited dark variants of them are dropped. The resulting order is own
 * theme, own branding, inherited theme, inherited branding, built-in default.
 */
export function resolveInheritedTheme<T>(
  parentTheme: T | null | undefined,
  ownTheme: T | null | undefined,
  ownBranding: unknown,
): T | null {
  if (ownTheme) return ownTheme;
  if (!isPlainObject(parentTheme)) return parentTheme ?? null;
  const theme = structuredClone(parentTheme) as Obj;
  if (!isPlainObject(ownBranding)) return theme as T;

  const logo = ownBranding.logo_url;
  if (!isUnset(logo)) {
    const widget = child(theme, "widget");
    widget.logo_url = logo;
    delete widget.logo_url_dark;
    const background = theme.page_background;
    if (isPlainObject(background) && background.logo_placement === "none") {
      delete background.logo_placement;
    }
  }

  const colors = isPlainObject(ownBranding.colors) ? ownBranding.colors : {};
  if (!isUnset(colors.primary)) {
    child(theme, "colors").primary_button = colors.primary;
    if (isPlainObject(theme.colors_dark))
      delete theme.colors_dark.primary_button;
  }

  const pageBackground = colors.page_background;
  if (isSetPageBackground(pageBackground)) {
    const background = child(theme, "page_background");
    // A plain colour moves into the theme; a gradient has no theme field, so
    // the theme's background is cleared and the page uses the branding one.
    background.background_color =
      typeof pageBackground === "string" ? pageBackground : "";
    background.background_image_url = "";
    delete background.background_color_dark;
    delete background.background_image_url_dark;
  }

  const font = isPlainObject(ownBranding.font)
    ? ownBranding.font.url
    : undefined;
  if (!isUnset(font)) child(theme, "fonts").font_url = font;

  return theme as T;
}

/**
 * The tenant this tenant inherits branding from, or undefined when it
 * inherits nothing: no multi-tenancy, opted out, synced, or it is the control
 * plane itself.
 */
export async function resolveBrandingParent(
  data: Pick<DataAdapters, "multiTenancyConfig">,
  tenantId: string,
): Promise<string | undefined> {
  // Only the resolver the runtime fallback installs decides inheritance; a
  // bare `controlPlaneTenantId` is used for access control alone.
  const resolve = data.multiTenancyConfig?.resolveControlPlane;
  if (!resolve) return undefined;
  const resolved = await resolve({ tenant_id: tenantId });
  return resolved && resolved.tenantId !== tenantId
    ? resolved.tenantId
    : undefined;
}

export interface InheritedBranding {
  /** Where the values come from; null when the tenant inherits nothing. */
  control_plane_tenant_id: string | null;
  /** The control plane's branding, without the fields a child never inherits. */
  branding: Branding | null;
  /** The control plane's default theme as stored. */
  theme: Theme | null;
  universal_login_template: UniversalLoginTemplate | null;
}

/**
 * The branding, default theme and template a tenant inherits. Nothing when
 * the control plane's branding has `scope: "local"`: its children each have
 * their own look and start from the built-in default.
 */
export async function readInheritedBranding(
  data: Pick<
    DataAdapters,
    "multiTenancyConfig" | "branding" | "themes" | "universalLoginTemplates"
  >,
  tenantId: string,
): Promise<InheritedBranding> {
  const nothing: InheritedBranding = {
    control_plane_tenant_id: null,
    branding: null,
    theme: null,
    universal_login_template: null,
  };
  const parent = await resolveBrandingParent(data, tenantId);
  if (!parent) return nothing;
  const [branding, theme, template] = await Promise.all([
    data.branding.get(parent),
    data.themes.get(parent, "default"),
    data.universalLoginTemplates.get(parent).catch(() => null),
  ]);
  if (!sharesBranding(branding)) return nothing;
  const inheritedBranding = branding ? structuredClone(branding) : null;
  for (const field of NON_INHERITED_BRANDING_FIELDS) {
    delete (inheritedBranding as Obj | null)?.[field];
  }
  return {
    control_plane_tenant_id: parent,
    branding: inheritedBranding,
    theme: theme ?? null,
    universal_login_template: template ?? null,
  };
}
