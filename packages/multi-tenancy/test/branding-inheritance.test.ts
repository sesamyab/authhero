import { describe, expect, it } from "vitest";
import type {
  Branding,
  DataAdapters,
  Theme,
  UniversalLoginTemplate,
} from "@authhero/adapter-interfaces";
import { createRuntimeFallbackAdapter } from "../src/middleware/settings-inheritance";
import { mergeInheritedFields } from "authhero";
import { computeLegacyConfig } from "../src/inheritance/legacy";
import { emptyConfigRows } from "../src/inheritance/types";

const CP = "control-plane";
const CHILD = "child";

const cpTheme = {
  themeId: "default",
  displayName: "Control plane",
  colors: {
    primary_button: "#000000",
    body_text: "#333333",
  },
  colors_dark: { primary_button: "#ffffff" },
  widget: { logo_url: "https://cp.example/logo.svg", logo_height: 52 },
} as unknown as Theme;

/** In-memory branding, themes and templates keyed by tenant. */
function createStore() {
  const branding = new Map<string, Branding>();
  const themes = new Map<string, Theme>();
  const templates = new Map<string, UniversalLoginTemplate>();
  const tenants = new Map<string, { id: string; config_sync?: string }>([
    [CP, { id: CP }],
    [CHILD, { id: CHILD }],
  ]);
  const adapters = {
    tenants: { get: async (id: string) => tenants.get(id) ?? null },
    branding: {
      get: async (t: string) => branding.get(t) ?? null,
      set: async (t: string, b: Branding) => {
        branding.set(t, { ...(branding.get(t) ?? {}), ...b });
      },
    },
    themes: {
      get: async (t: string, id: string) => themes.get(`${t}:${id}`) ?? null,
      create: async (t: string, theme: Theme, id = "default") => {
        const row = { ...theme, themeId: id };
        themes.set(`${t}:${id}`, row);
        return row;
      },
      update: async () => true,
      remove: async (t: string, id: string) => themes.delete(`${t}:${id}`),
    },
    universalLoginTemplates: {
      get: async (t: string) => templates.get(t) ?? null,
      set: async (t: string, tpl: UniversalLoginTemplate) => {
        templates.set(t, tpl);
      },
      delete: async (t: string) => {
        templates.delete(t);
      },
    },
  } as unknown as DataAdapters;
  return { adapters, branding, themes, templates, tenants };
}

describe("mergeInheritedFields", () => {
  it("returns null when neither side has a row", () => {
    expect(mergeInheritedFields(null, null)).toBeNull();
    expect(mergeInheritedFields(undefined, undefined)).toBeNull();
  });

  it("returns the side that exists", () => {
    expect(mergeInheritedFields({ a: 1 }, null)).toEqual({ a: 1 });
    expect(mergeInheritedFields(null, { a: 1 })).toEqual({ a: 1 });
  });

  it("lets set fields win and inherits unset ones, nested", () => {
    expect(
      mergeInheritedFields<Record<string, unknown>>(
        { a: "parent", b: "parent", nested: { x: 1, y: 2 }, list: [1, 2] },
        { a: "child", b: "", nested: { y: 3 }, list: [9] },
      ),
    ).toEqual({ a: "child", b: "parent", nested: { x: 1, y: 3 }, list: [9] });
  });

  it("treats null and empty strings as unset", () => {
    expect(
      mergeInheritedFields<Record<string, unknown>>(
        { a: "parent", b: "parent" },
        { a: null, b: "" },
      ),
    ).toEqual({ a: "parent", b: "parent" });
  });

  it("does not let a merge result alias the parent", () => {
    const parent = { nested: { x: 1 } };
    const merged = mergeInheritedFields<typeof parent>(parent, null)!;
    merged.nested.x = 2;
    expect(parent.nested.x).toBe(1);
  });

  it("replaces a parent object with a child string (page_background)", () => {
    expect(
      mergeInheritedFields<Branding>(
        { colors: { primary: "#000", page_background: { type: "solid" } } },
        { colors: { primary: "", page_background: "#fff" } },
      ),
    ).toEqual({ colors: { primary: "#000", page_background: "#fff" } });
  });
});

describe("runtime fallback for branding, themes and templates", () => {
  const wrap = (base: DataAdapters, controlPlaneTenantId: string | undefined) =>
    createRuntimeFallbackAdapter(base, { controlPlaneTenantId });

  describe("branding", () => {
    it("falls back to the control plane when the child has none", async () => {
      const store = createStore();
      store.branding.set(CP, {
        colors: { primary: "#000000" },
        logo_url: "https://cp.example/logo.svg",
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        colors: { primary: "#000000" },
        logo_url: "https://cp.example/logo.svg",
      });
    });

    it("keeps the inherited background next to an empty stored gradient", async () => {
      const store = createStore();
      store.branding.set(CP, {
        colors: { primary: "#000000", page_background: "#abcdef" },
      });
      store.branding.set(CHILD, {
        colors: { primary: "#ff0000", page_background: {} },
      });
      const data = wrap(store.adapters, CP);
      expect((await data.branding.get(CHILD))?.colors).toEqual({
        primary: "#ff0000",
        page_background: "#abcdef",
      });
    });

    it("keeps the rest inherited when the child overrides one field", async () => {
      const store = createStore();
      store.branding.set(CP, {
        colors: {
          primary: "#000000",
          page_background: { type: "solid", start: "#eeeeee" },
        },
        logo_url: "https://cp.example/logo.svg",
        dark_mode: "auto",
      });
      store.branding.set(CHILD, { colors: { primary: "#ff0000" } });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        colors: {
          primary: "#ff0000",
          page_background: { type: "solid", start: "#eeeeee" },
        },
        logo_url: "https://cp.example/logo.svg",
        dark_mode: "auto",
      });
    });

    it("inherits a field the child cleared with an empty string", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "https://cp.example/logo.svg" });
      store.branding.set(CHILD, { logo_url: "" });
      const data = wrap(store.adapters, CP);
      expect((await data.branding.get(CHILD))?.logo_url).toBe(
        "https://cp.example/logo.svg",
      );
    });

    it("returns null when neither tenant has branding", async () => {
      const data = wrap(createStore().adapters, CP);
      expect(await data.branding.get(CHILD)).toBeNull();
    });

    it("returns the control plane's own branding unmerged", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg" });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CP)).toEqual({ logo_url: "cp.svg" });
    });

    it("does not inherit the terms and privacy links", async () => {
      const store = createStore();
      store.branding.set(CP, {
        logo_url: "cp.svg",
        terms_url: "https://cp.example/terms",
        privacy_url: "https://cp.example/privacy",
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({ logo_url: "cp.svg" });

      store.branding.set(CHILD, { terms_url: "https://child.example/terms" });
      expect(await data.branding.get(CHILD)).toEqual({
        logo_url: "cp.svg",
        terms_url: "https://child.example/terms",
      });
    });

    it("does not inherit the control plane's publishing fields", async () => {
      const store = createStore();
      store.branding.set(CP, {
        logo_url: "cp.svg",
        scope: "shared",
        override: "fields",
        enforce: true,
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({ logo_url: "cp.svg" });
    });

    it("drops the inherited dark favicon next to the child's own", async () => {
      const store = createStore();
      store.branding.set(CP, {
        favicon_url: "cp.ico",
        favicon_url_dark: "cp-dark.ico",
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        favicon_url: "cp.ico",
        favicon_url_dark: "cp-dark.ico",
      });
      store.branding.set(CHILD, { favicon_url: "child.ico" });
      expect(await data.branding.get(CHILD)).toEqual({
        favicon_url: "child.ico",
      });
    });

    it("drops the inherited dark powered-by logo next to the child's own", async () => {
      const store = createStore();
      store.branding.set(CP, {
        powered_by_logo_url: "cp.svg",
        powered_by_logo_url_dark: "cp-dark.svg",
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        powered_by_logo_url: "cp.svg",
        powered_by_logo_url_dark: "cp-dark.svg",
      });
      store.branding.set(CHILD, { powered_by_logo_url: "child.svg" });
      expect(await data.branding.get(CHILD)).toEqual({
        powered_by_logo_url: "child.svg",
      });
    });

    it("drops the inherited powered-by link next to the child's own logo", async () => {
      const store = createStore();
      store.branding.set(CP, {
        powered_by_logo_url: "cp.svg",
        powered_by_logo_link_url: "https://cp.example",
      });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        powered_by_logo_url: "cp.svg",
        powered_by_logo_link_url: "https://cp.example",
      });
      store.branding.set(CHILD, { powered_by_logo_url: "child.svg" });
      expect(await data.branding.get(CHILD)).toEqual({
        powered_by_logo_url: "child.svg",
      });
    });

    it("writes only to the child's own row", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg" });
      const data = wrap(store.adapters, CP);
      await data.branding.set(CHILD, { colors: { primary: "#ff0000" } });
      expect(store.branding.get(CHILD)).toEqual({
        colors: { primary: "#ff0000" },
      });
      expect(store.branding.get(CP)).toEqual({ logo_url: "cp.svg" });
    });
  });

  describe("themes", () => {
    it("falls back to the control plane's theme", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, cpTheme);
      const data = wrap(store.adapters, CP);
      expect(await data.themes.get(CHILD, "default")).toEqual(cpTheme);
    });

    it("keeps a child's own theme row whole", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, cpTheme);
      const own = {
        themeId: "default",
        colors: { primary_button: "#ff0000" },
        // A stored theme without a logo: must not pick up the control plane's.
        widget: { logo_url: "", logo_height: 40 },
      } as unknown as Theme;
      store.themes.set(`${CHILD}:default`, own);
      const data = wrap(store.adapters, CP);
      expect(await data.themes.get(CHILD, "default")).toEqual(own);
    });

    it("lets the child's own branding win over the inherited theme", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, {
        ...cpTheme,
        colors_dark: { primary_button: "#ffffff", body_text: "#eeeeee" },
        widget: {
          logo_url: "https://cp.example/logo.svg",
          logo_url_dark: "https://cp.example/logo-dark.svg",
          logo_height: 52,
        },
        page_background: {
          background_color: "#f0f0f0",
          background_image_url: "https://cp.example/bg.jpg",
          background_color_dark: "#101010",
          logo_placement: "none",
        },
        fonts: { font_url: "https://cp.example/font.css" },
      } as unknown as Theme);
      store.branding.set(CHILD, {
        logo_url: "https://child.example/logo.svg",
        colors: { primary: "#ff0000", page_background: "#abcdef" },
        font: { url: "https://child.example/font.css" },
      });
      const data = wrap(store.adapters, CP);
      const theme = (await data.themes.get(CHILD, "default")) as any;
      expect(theme.widget).toEqual({
        logo_url: "https://child.example/logo.svg",
        logo_height: 52,
      });
      expect(theme.colors.primary_button).toBe("#ff0000");
      expect(theme.colors.body_text).toBe("#333333");
      expect(theme.colors_dark).toEqual({ body_text: "#eeeeee" });
      expect(theme.page_background).toEqual({
        background_color: "#abcdef",
        background_image_url: "",
      });
      expect(theme.fonts.font_url).toBe("https://child.example/font.css");
    });

    it("keeps the inherited background for an empty stored gradient", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, {
        ...cpTheme,
        page_background: {
          background_color: "#f0f0f0",
          background_image_url: "https://cp.example/bg.jpg",
        },
      } as unknown as Theme);
      // The SQL adapters return an empty gradient object for every row.
      store.branding.set(CHILD, {
        dark_mode: "dark",
        colors: { page_background: {} },
      } as unknown as Branding);
      const data = wrap(store.adapters, CP);
      const theme = (await data.themes.get(CHILD, "default")) as any;
      expect(theme.page_background).toEqual({
        background_color: "#f0f0f0",
        background_image_url: "https://cp.example/bg.jpg",
      });
    });

    it("clears the inherited background for a child's own gradient", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, {
        ...cpTheme,
        page_background: { background_color: "#f0f0f0" },
      } as unknown as Theme);
      store.branding.set(CHILD, {
        colors: {
          primary: "",
          page_background: {
            type: "linear-gradient",
            start: "#000",
            end: "#fff",
          },
        },
      } as Branding);
      const data = wrap(store.adapters, CP);
      const theme = (await data.themes.get(CHILD, "default")) as any;
      expect(theme.page_background.background_color).toBe("");
      expect(theme.colors.primary_button).toBe("#000000");
    });

    it("keeps the control plane's dark colours for the child", async () => {
      const store = createStore();
      store.themes.set(`${CP}:default`, cpTheme);
      const data = wrap(store.adapters, CP);
      const theme = await data.themes.get(CHILD, "default");
      expect(theme?.colors_dark).toEqual({ primary_button: "#ffffff" });
    });

    it("returns null when neither tenant has the theme", async () => {
      const data = wrap(createStore().adapters, CP);
      expect(await data.themes.get(CHILD, "default")).toBeNull();
    });
  });

  describe("universal login template", () => {
    it("falls back to the control plane's template", async () => {
      const store = createStore();
      store.templates.set(CP, { body: "<cp/>" });
      const data = wrap(store.adapters, CP);
      expect(await data.universalLoginTemplates.get(CHILD)).toEqual({
        body: "<cp/>",
      });
    });

    it("prefers the child's own template", async () => {
      const store = createStore();
      store.templates.set(CP, { body: "<cp/>" });
      store.templates.set(CHILD, { body: "<child/>" });
      const data = wrap(store.adapters, CP);
      expect(await data.universalLoginTemplates.get(CHILD)).toEqual({
        body: "<child/>",
      });
    });
  });

  describe("when the control plane does not share its branding", () => {
    it("shares neither branding, theme nor template", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg", scope: "local" });
      store.themes.set(`${CP}:default`, cpTheme);
      store.templates.set(CP, { body: "<cp/>" });
      store.branding.set(CHILD, { colors: { primary: "#ff0000" } });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toEqual({
        colors: { primary: "#ff0000" },
      });
      expect(await data.themes.get(CHILD, "default")).toBeNull();
      expect(await data.universalLoginTemplates.get(CHILD)).toBeNull();
    });

    it("shares everything with an explicit shared scope", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg", scope: "shared" });
      store.themes.set(`${CP}:default`, cpTheme);
      const data = wrap(store.adapters, CP);
      expect((await data.branding.get(CHILD))?.logo_url).toBe("cp.svg");
      expect(await data.themes.get(CHILD, "default")).toEqual(cpTheme);
    });
  });

  describe("when nothing is inherited", () => {
    it("reads only the tenant's own rows without a control plane", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg" });
      store.themes.set(`${CP}:default`, cpTheme);
      store.templates.set(CP, { body: "<cp/>" });
      const data = wrap(store.adapters, undefined);
      expect(await data.branding.get(CHILD)).toBeNull();
      expect(await data.themes.get(CHILD, "default")).toBeNull();
      expect(await data.universalLoginTemplates.get(CHILD)).toBeNull();
    });

    it("reads only the tenant's own rows when it opted out", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg" });
      const data = createRuntimeFallbackAdapter(store.adapters, {
        controlPlaneTenantId: CP,
        resolveControlPlane: () => undefined,
      });
      expect(await data.branding.get(CHILD)).toBeNull();
    });

    it("reads only the tenant's own rows once it is synced", async () => {
      const store = createStore();
      store.branding.set(CP, { logo_url: "cp.svg" });
      store.tenants.set(CHILD, { id: CHILD, config_sync: "synced" });
      const data = wrap(store.adapters, CP);
      expect(await data.branding.get(CHILD)).toBeNull();
    });
  });
});

describe("computeLegacyConfig", () => {
  it("inherits no look from a control plane that keeps it local", () => {
    const legacy = computeLegacyConfig(
      { ...emptyConfigRows(), branding: { colors: { primary: "#ff0000" } } },
      {
        ...emptyConfigRows(),
        branding: { logo_url: "cp.svg", scope: "local" },
        theme: cpTheme,
      },
    );
    expect(legacy.branding).toEqual({ colors: { primary: "#ff0000" } });
    expect(legacy.theme).toBeNull();
  });

  it("mirrors the runtime merge for branding and the theme", () => {
    const legacy = computeLegacyConfig(
      {
        ...emptyConfigRows(),
        branding: { colors: { primary: "#ff0000" } },
      },
      {
        ...emptyConfigRows(),
        branding: { colors: { primary: "#000000" }, logo_url: "cp.svg" },
        theme: cpTheme,
      },
    );
    expect(legacy.branding).toEqual({
      colors: { primary: "#ff0000" },
      logo_url: "cp.svg",
    });
    expect(legacy.theme).toEqual({
      ...cpTheme,
      colors: { ...cpTheme.colors, primary_button: "#ff0000" },
      colors_dark: {},
    });
  });
});
