/**
 * Branding inheritance from a control plane.
 *
 * `GET /api/v2/branding/inherited` tells which branding, default theme and
 * universal login template a child tenant inherits, and which of them it
 * stores itself. The form shows the effective values (own over inherited);
 * on save a field that still equals the inherited value is not stored, so it
 * keeps following the control plane. Branding merges per field (terms and
 * privacy links are not inherited), the theme and template are inherited as a
 * whole.
 */

type Obj = Record<string, unknown>;

export const INHERITANCE_KEY = "__inheritance";
/** Which of branding and theme the tenant stores, for any tenant. */
export const OWN_KEY = "__own";
/** Whether the built-in AuthHero assets fill unset fields. */
export const BUILT_IN_KEY = "__built_in";

export interface BrandingInheritance {
  control_plane_tenant_id: string | null;
  inherited: {
    branding: Obj | null;
    theme: Obj | null;
    universal_login_template: { body: string } | null;
  };
  own: {
    branding: boolean;
    theme: boolean;
    universal_login_template: boolean;
  };
  /** False when the deployment turned off the built-in AuthHero assets. */
  built_in_branding?: boolean;
  /** The tenant's own branding row as stored (`{}` when it has none). */
  own_branding: Obj;
}

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Enum fields have no "" form; null unsets them.
const ENUM_KEYS = new Set(["dark_mode"]);

const isUnset = (v: unknown) => v === undefined || v === null || v === "";

/**
 * Branding fields that belong to a light image: its dark variant, and the
 * powered-by mark's link (as on the server).
 */
export const IMAGE_COMPANIONS = [
  ["favicon_url", "favicon_url_dark"],
  ["powered_by_logo_url", "powered_by_logo_url_dark"],
  ["powered_by_logo_url", "powered_by_logo_link_url"],
] as const;

/** Field-by-field merge: set child values win, unset ones are inherited. */
export function mergeInherited(parent: unknown, child: unknown): unknown {
  if (!isObj(parent)) return child ?? parent;
  if (!isObj(child)) return isUnset(child) ? parent : child;
  const out: Obj = {};
  for (const key of new Set([...Object.keys(parent), ...Object.keys(child)])) {
    const own = child[key];
    const inherited = parent[key];
    if (isUnset(own)) out[key] = isUnset(inherited) ? own : inherited;
    else if (isObj(own) && isObj(inherited))
      out[key] = mergeInherited(inherited, own);
    else out[key] = own;
  }
  return out;
}

/** Reads a dotted path (`colors.primary`). */
export function getPath(obj: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((acc, key) => (isObj(acc) ? acc[key] : undefined), obj);
}

/** Which of branding and theme the tenant stores; undefined when unknown. */
export function getOwn(
  record: unknown,
): BrandingInheritance["own"] | undefined {
  const value = isObj(record) ? record[OWN_KEY] : undefined;
  if (isObj(value)) return value as BrandingInheritance["own"];
  return getInheritance(record)?.own;
}

export function getInheritance(
  record: unknown,
): BrandingInheritance | undefined {
  const value = isObj(record) ? record[INHERITANCE_KEY] : undefined;
  return isObj(value) && value.control_plane_tenant_id
    ? (value as unknown as BrandingInheritance)
    : undefined;
}

/**
 * Turns the branding record the API returns into the one the form edits:
 * the effective values, with the inheritance metadata attached. A tenant
 * that inherits nothing gets its record back unchanged.
 */
export function applyBrandingInheritance(
  record: Obj,
  inheritance: Omit<BrandingInheritance, "own_branding"> | null | undefined,
): Obj {
  if (!inheritance) return record;
  // Servers before `built_in_branding` always filled in the built-in assets.
  const builtIn = inheritance.built_in_branding !== false;
  if (!inheritance.control_plane_tenant_id) {
    return { ...record, [OWN_KEY]: inheritance.own, [BUILT_IN_KEY]: builtIn };
  }
  const { themes, id, ...branding } = record;
  // Without its own row the API answers `{}` (older servers answered with
  // the built-in defaults, which are not what the tenant renders with).
  const ownBranding = inheritance.own.branding ? branding : {};
  // As at runtime: a dark favicon or powered-by logo, or the powered-by
  // link, is only inherited while the tenant has no light image of its own.
  const inherited: Obj = { ...(inheritance.inherited.branding ?? {}) };
  for (const [light, companion] of IMAGE_COMPANIONS) {
    if (!isUnset(ownBranding[light])) delete inherited[companion];
  }
  return {
    ...(mergeInherited(inherited, ownBranding) as Obj),
    id,
    themes,
    [INHERITANCE_KEY]: { ...inheritance, own_branding: ownBranding },
    [OWN_KEY]: inheritance.own,
    [BUILT_IN_KEY]: builtIn,
  };
}

/**
 * The form record after a save whose re-read failed: the saved row (the
 * tenant's own) with the last known inherited values merged in, and the
 * ownership updated (the tenant now stores branding, and a theme if one was
 * saved), so Raw JSON and Reset see the saved values as the tenant's own.
 * `brandingSaved: false` when the save sent no branding (only the theme
 * changed): the tenant's branding ownership is then as before.
 */
export function brandingAfterSave(
  previous: Obj,
  saved: Obj,
  savedThemes?: unknown,
  { brandingSaved = true }: { brandingSaved?: boolean } = {},
): Obj {
  const record = {
    ...saved,
    themes: savedThemes ?? previous.themes,
    id: previous.id ?? "branding",
  };
  const ownBefore = getOwn(previous);
  if (!ownBefore) return record;
  const own = {
    ...ownBefore,
    branding: ownBefore.branding || brandingSaved,
    theme: ownBefore.theme || savedThemes !== undefined,
  };
  const inheritance = getInheritance(previous);
  return applyBrandingInheritance(
    record,
    inheritance
      ? { ...inheritance, own }
      : {
          control_plane_tenant_id: null,
          inherited: {
            branding: null,
            theme: null,
            universal_login_template: null,
          },
          own,
          built_in_branding: previous[BUILT_IN_KEY] !== false,
        },
  );
}

const DARK_MODE_PAIR = ["dark_mode", "dark_mode_toggle"] as const;

/**
 * Drops inherited values from a branding PATCH. A field equal to the
 * inherited value is left out, or cleared (`""` for a string, `null` for an
 * enum or boolean) when the tenant stored its own value before (that is how
 * "Reset" clears an override).
 */
export function stripInheritedBranding(data: Obj, previous?: Obj): Obj {
  const {
    [INHERITANCE_KEY]: _ignored,
    [OWN_KEY]: _own,
    [BUILT_IN_KEY]: _builtIn,
    ...rest
  } = data;
  const inheritance = getInheritance(previous);
  if (!inheritance?.inherited.branding) return rest;

  const strip = (value: Obj, inherited: Obj, own: Obj): Obj => {
    const out: Obj = {};
    for (const [key, v] of Object.entries(value)) {
      // An unset theme switch is on, as in the label and at runtime: a
      // stored `true` is then the inherited value, not an override.
      const parent =
        key === "dark_mode_toggle" && isUnset(inherited[key])
          ? true
          : inherited[key];
      const mine = own[key];
      if (isObj(v) && isObj(parent)) {
        const nested = strip(v, parent, isObj(mine) ? mine : {});
        if (Object.keys(nested).length) out[key] = nested;
      } else if (
        !isUnset(parent) &&
        JSON.stringify(v) === JSON.stringify(parent)
      ) {
        // Back at the inherited value: clear the tenant's own one, with ""
        // for a string and null for an enum or boolean.
        if (typeof mine === "string" && mine !== "") {
          out[key] = typeof v === "string" && !ENUM_KEYS.has(key) ? "" : null;
        } else if (typeof mine === "boolean") {
          out[key] = null;
        }
      } else {
        out[key] = v;
      }
    }
    return out;
  };

  const { themes, ...branding } = rest;
  const out = strip(
    branding,
    inheritance.inherited.branding,
    inheritance.own_branding,
  );
  // The color scheme and its theme switch are one choice ("Always light" is
  // light without a switch): while either stays the tenant's own, keep both,
  // so a later change to the control plane's scheme can't alter it.
  if (DARK_MODE_PAIR.some((key) => !isUnset(out[key]))) {
    for (const key of DARK_MODE_PAIR) {
      if (!isUnset(branding[key])) out[key] = branding[key];
    }
  }
  return {
    ...out,
    ...(themes !== undefined ? { themes } : {}),
  };
}
