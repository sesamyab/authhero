import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { useSearchParams } from "react-router-dom";
import { useRecordContext } from "ra-core";
import { ChevronDown, ChevronRight, Moon, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useConfirm } from "@/components/useConfirm";
import { BooleanInput } from "@/components/admin";
import { SelectInput } from "./select-input";
import { ColorInput, type ColorInputProps } from "./color-input";
import { useInheritedThemeBadge } from "./inherited-field";
import { AssetUrlInput } from "./asset-url-input";
import { UnitInput } from "./unit-input";
import { ThemesRawEditor } from "./themes-raw";
import { darkModeChoice } from "./dark-mode";
import { BUILT_IN_ASSETS, builtInAssetsApply } from "./built-in";
import {
  CORE_COLOR_KEYS,
  contrastWarnings,
  deriveDependentColors,
  effectiveDarkColors,
  fallbackDarkPageBackground,
  completeLightColors,
  isValidColor,
  type ThemeColors,
} from "./theme-colors";
import {
  THEME_PRESETS,
  findThemePreset,
  presetFieldValues,
  type ThemePreset,
} from "./themePresets";
import { ViewSwitch } from "@/components/ViewSwitch";
import { Notice } from "@/components/Notice";

const keepEmptyString = (v: string | null | undefined) => v ?? "";

type ColorKey = string;

const colorLabels: Record<ColorKey, string> = {
  primary_button: "Primary color (buttons)",
  widget_background: "Widget background",
  body_text: "Text",
  links_focused_components: "Links",
  widget_border: "Widget border",
  error: "Error",
  primary_button_label: "Primary button label",
  secondary_button_border: "Secondary button border",
  secondary_button_label: "Secondary button label",
  base_focus_color: "Focus",
  base_hover_color: "Hover",
  header: "Title",
  icons: "Icons",
  input_background: "Input background",
  input_border: "Input border",
  input_filled_text: "Input text",
  input_labels_placeholders: "Input labels and placeholders",
  success: "Success",
};

/** The colour fields of each group, in display order. */
const COLOR_GROUPS = {
  general: [
    "primary_button",
    "links_focused_components",
    "body_text",
    "header",
    "icons",
    "error",
    "success",
  ],
  widget: ["widget_background", "widget_border"],
  controls: [
    "primary_button_label",
    "secondary_button_border",
    "secondary_button_label",
    "base_focus_color",
    "base_hover_color",
    "input_background",
    "input_border",
    "input_filled_text",
    "input_labels_placeholders",
  ],
} satisfies Record<string, ColorKey[]>;

const coreKeys: ColorKey[] = [...CORE_COLOR_KEYS];

type Scheme = "light" | "dark";

const fontSections: { key: string; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "subtitle", label: "Subtitle" },
  { key: "body_text", label: "Body text" },
  { key: "buttons_text", label: "Button text" },
  { key: "input_labels", label: "Input labels" },
  { key: "links", label: "Links" },
];

const shapeChoices = [
  { id: "pill", name: "Pill" },
  { id: "rounded", name: "Rounded" },
  { id: "sharp", name: "Sharp" },
];

/**
 * Tells the page which scheme the field being edited belongs to, so the
 * preview can follow (focusing a dark field shows the dark preview).
 */
const SchemeFocusContext = createContext<(scheme: Scheme) => void>(() => {});

/**
 * What the dark colour `k` renders as while the tenant leaves it unset: the
 * AuthHero dark palette (what the login page uses too), as adjusted by the
 * tenant's other dark overrides (a dark primary carries its hover and label).
 */
function useDarkFallback(k: ColorKey) {
  const dark = useWatch({ name: "themes.colors_dark" }) as
    | ThemeColors
    | undefined;
  const { [k]: _own, ...others } = (dark ?? {}) as Record<string, string>;
  return effectiveDarkColors(others as ThemeColors)[k];
}

/**
 * Whether the login page can show the dark scheme. `dark_mode` is the
 * effective value (own or inherited); unset, or light locked, means off.
 */
function useDarkModeOn(): boolean {
  const [darkMode, toggle] = useWatch({
    name: ["dark_mode", "dark_mode_toggle"],
  }) as [string | null | undefined, boolean | null | undefined];
  return darkModeChoice(darkMode, toggle) !== "off";
}

/** A field's light and dark value side by side. */
function LightDark({ light, dark }: { light: ReactNode; dark: ReactNode }) {
  const onFocusScheme = useContext(SchemeFocusContext);
  const darkModeOn = useDarkModeOn();
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div onFocusCapture={() => onFocusScheme("light")}>{light}</div>
      <div
        onFocusCapture={() => onFocusScheme("dark")}
        // With dark mode off the dark values are saved but unused: keep them
        // editable (so a dark theme can be prepared first) and tone them down.
        className={darkModeOn ? undefined : "[&_label]:text-muted-foreground"}
      >
        {dark}
      </div>
    </div>
  );
}

/** Opens another tab of the branding page. */
function TabLink({
  tab,
  children,
}: {
  tab: "style" | "universal-login";
  children: ReactNode;
}) {
  const [, setSearchParams] = useSearchParams();
  return (
    <button
      type="button"
      className="text-primary underline"
      onClick={() =>
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set("tab", tab);
            return next;
          },
          { replace: true },
        )
      }
    >
      {children}
    </button>
  );
}

function DarkModeOffNotice() {
  if (useDarkModeOn()) return null;
  return (
    <Notice tone="neutral" icon={<Moon />}>
      The login page is always light, so the dark values below aren&apos;t used
      yet. Change it under <TabLink tab="style">Style</TabLink>.
    </Notice>
  );
}

/** Set while the theme is inherited and read-only: every value is inherited. */
const ThemeReadOnlyContext = createContext(false);

/**
 * A dark colour field whose badge says "Inherited" for an inherited value.
 * A read-only inherited theme shows no badges: every value is inherited.
 */
function DarkColorInput(props: ColorInputProps) {
  const badge = useInheritedThemeBadge(props.source);
  const readOnly = useContext(ThemeReadOnlyContext);
  return (
    <ColorInput
      {...props}
      valueLabel={badge}
      effectiveLabel={readOnly ? undefined : props.effectiveLabel}
    />
  );
}

function ColorPair({ k }: { k: ColorKey }) {
  const fallback = useDarkFallback(k);
  return (
    <LightDark
      light={
        <ColorInput source={`themes.colors.${k}`} label={colorLabels[k]} />
      }
      dark={
        <DarkColorInput
          source={`themes.colors_dark.${k}`}
          label={`${colorLabels[k]} (dark)`}
          clearable
          effectiveValue={fallback}
          effectiveLabel="Default"
        />
      }
    />
  );
}

function ColorPairs({ keys }: { keys: ColorKey[] }) {
  return (
    <>
      {keys.map((k) => (
        <ColorPair key={k} k={k} />
      ))}
    </>
  );
}

/** Clears the given dark colours, so each one goes back to its default. */
function ResetDarkGroupButton({
  keys,
  label,
}: {
  keys: ColorKey[];
  label: string;
}) {
  const { getValues, setValue } = useFormContext();
  const dark = useWatch({ name: "themes.colors_dark" }) as
    | ThemeColors
    | undefined;
  const overridden = keys.some((k) => !!dark?.[k]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={!overridden}
      aria-label={`Reset ${label} dark colors`}
      onClick={() => {
        for (const k of keys) {
          if (getValues(`themes.colors_dark.${k}`)) {
            setValue(`themes.colors_dark.${k}`, "", { shouldDirty: true });
          }
        }
      }}
    >
      <RotateCcw className="mr-2 h-4 w-4" />
      Reset dark colors
    </Button>
  );
}

/**
 * While a dependent colour (button label, focus, hover, header, input
 * colours ...) still holds what the previous core would have derived, keep it
 * in step with the core. A dependent the user has set to something else is
 * left alone.
 */
/**
 * The core colours a preset is about to write. `useFollowCore` takes that
 * change as its new starting point instead of re-deriving the dependents, so
 * the preset's own dependent colours stay as set.
 */
const PresetWriteContext = createContext<{
  current: ThemeColors | null;
} | null>(null);

function useFollowCore(presetWrite: { current: ThemeColors | null }) {
  const { getValues, setValue } = useFormContext();
  const values = useWatch({
    name: coreKeys.map((k) => `themes.colors.${k}`),
  }) as (string | undefined)[];
  const prev = useRef<ThemeColors | null>(null);

  useEffect(() => {
    const current: ThemeColors = {};
    coreKeys.forEach((k, i) => (current[k] = values?.[i] || undefined));
    // Wait until every set value is a complete, valid colour (hex, rgb(),
    // hsl() or a named colour); a half-typed value would derive garbage.
    if (Object.values(current).some((v) => v && !isValidColor(v))) return;
    const before = prev.current;
    prev.current = current;
    const fromPreset = presetWrite.current;
    presetWrite.current = null;
    if (!before) return;
    if (
      fromPreset &&
      coreKeys.every(
        (k) =>
          (fromPreset[k] ?? "").toLowerCase() ===
          (current[k] ?? "").toLowerCase(),
      )
    ) {
      return;
    }
    if (coreKeys.every((k) => before[k] === current[k])) return;
    const was = deriveDependentColors(before);
    const next = deriveDependentColors(current);
    for (const [k, derived] of Object.entries(next)) {
      const path = `themes.colors.${k}`;
      const existing = getValues(path) as string | undefined;
      const follows =
        !existing || existing.toLowerCase() === was[k]?.toLowerCase();
      if (follows && existing !== derived) {
        setValue(path, derived, { shouldDirty: true });
      }
    }
  }, [values, getValues, setValue, presetWrite]);
}

function ContrastWarnings({ scheme }: { scheme: Scheme }) {
  const light = useWatch({ name: "themes.colors" }) as ThemeColors | undefined;
  const dark = useWatch({ name: "themes.colors_dark" }) as
    | ThemeColors
    | undefined;
  const palette: ThemeColors =
    scheme === "light" ? completeLightColors(light) : effectiveDarkColors(dark);
  const warnings = contrastWarnings(palette);
  if (!warnings.length) return null;
  return (
    <Notice tone="warning">
      <div className="font-medium">
        Low contrast in the {scheme} palette (WCAG)
      </div>
      <ul className="mt-1 list-disc pl-5">
        {warnings.map((w) => (
          <li key={w.label}>
            {w.label}: {w.ratio.toFixed(1)}:1 (needs {w.min}:1)
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function Group({
  id,
  title,
  description,
  action,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={`theme-group-${id}`}
      data-group={id}
      className="flex flex-col gap-4 rounded-md border bg-card p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id={`theme-group-${id}`} className="text-base font-semibold">
            {title}
          </h4>
          {description && (
            <p className="mt-1 text-xs text-muted-foreground">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A collapsed section. Its fields stay mounted so their values stay in the form. */
function Collapsible({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      data-group={id}
      className="flex flex-col gap-4 rounded-md border bg-card p-3"
    >
      {/* Not a <button>: a locked (disabled) theme fieldset would disable
          it, and the section should still open to show its values. */}
      <div
        role="button"
        tabIndex={0}
        className="flex cursor-pointer items-center gap-2 text-left text-base font-semibold"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((o) => !o);
          }
        }}
        aria-expanded={open}
        aria-controls={`theme-${id}`}
      >
        {open ? (
          <ChevronDown className="h-4 w-4" />
        ) : (
          <ChevronRight className="h-4 w-4" />
        )}
        {title}
      </div>
      <div
        id={`theme-${id}`}
        className={open ? "flex flex-col gap-4" : "hidden"}
      >
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
        {children}
      </div>
    </section>
  );
}

const twoColumns = "grid grid-cols-1 gap-4 sm:grid-cols-2";

interface SchemeControl {
  /**
   * Called with the scheme of the field being edited, so the preview can
   * show it.
   */
  onSchemeChange?: (scheme: Scheme) => void;
}

function ThemesFormFields({ onSchemeChange }: SchemeControl) {
  const presetWrite = useRef<ThemeColors | null>(null);
  useFollowCore(presetWrite);
  // Both read before combining, so the hooks run in the same order always.
  const themeLogo = useWatch({ name: "themes.widget.logo_url" }) as
    | string
    | undefined;
  const brandingLogo = useWatch({ name: "logo_url" }) as string | undefined;
  const brandingFont = useWatch({ name: "font.url" }) as string | undefined;
  const record = useRecordContext();
  const builtInAssets = builtInAssetsApply(record);
  const lightLogo =
    themeLogo ||
    brandingLogo ||
    (builtInAssets ? BUILT_IN_ASSETS.logo_url : undefined);
  // What an empty theme logo or font renders as: the Style tab's value (own
  // or inherited), else the built-in asset.
  const styleFallback = (styleValue: string | undefined, builtIn: string) => {
    if (styleValue) {
      return { fallbackValue: styleValue, fallbackLabel: "From the Style tab" };
    }
    return builtInAssets
      ? { fallbackValue: builtIn, fallbackLabel: "AuthHero default" }
      : {};
  };
  const pageBackground = useWatch({ name: "themes.page_background" }) as
    | {
        background_color?: string;
        background_image_url?: string;
        background_image_url_dark?: string;
      }
    | undefined;

  return (
    <PresetWriteContext.Provider value={presetWrite}>
      <SchemeFocusContext.Provider value={(s) => onSchemeChange?.(s)}>
        <div className="flex max-w-3xl flex-col gap-6">
          <ThemePresetPicker />

          <ContrastWarnings scheme="light" />
          <ContrastWarnings scheme="dark" />

          <Group
            id="colors"
            title="Colors"
            description="An empty dark field uses the AuthHero dark theme, not your light colors."
            action={
              <ResetDarkGroupButton
                keys={COLOR_GROUPS.general}
                label="general"
              />
            }
          >
            <ColorPairs keys={COLOR_GROUPS.general} />
            <p className="text-xs text-muted-foreground">
              Button label, focus, hover, title and input colors follow the
              primary, text and widget colors unless you set them yourself.
            </p>
          </Group>

          <Group
            id="page"
            title="Page"
            description={
              <>
                The page behind the widget. The logo in a header bar, the theme
                switch, the language picker and other page chrome are set by the{" "}
                <TabLink tab="universal-login">
                  Universal Login template
                </TabLink>
                .
              </>
            }
          >
            <LightDark
              light={
                <ColorInput
                  source="themes.page_background.background_color"
                  label="Background color"
                />
              }
              dark={
                <DarkColorInput
                  source="themes.page_background.background_color_dark"
                  label="Background color (dark)"
                  clearable
                  effectiveValue={fallbackDarkPageBackground(pageBackground)}
                  effectiveLabel="Default"
                />
              }
            />
            <LightDark
              light={
                <AssetUrlInput
                  source="themes.page_background.background_image_url"
                  label="Background image URL"
                  kind="background"
                  parse={keepEmptyString}
                />
              }
              dark={
                <AssetUrlInput
                  source="themes.page_background.background_image_url_dark"
                  label="Background image URL (dark)"
                  kind="background"
                  parse={keepEmptyString}
                />
              }
            />
            <SelectInput
              source="themes.page_background.page_layout"
              label="Widget position"
              helperText="Where the widget sits on the page."
              choices={[
                { id: "center", name: "Center" },
                { id: "left", name: "Left" },
                { id: "right", name: "Right" },
              ]}
            />
            <LightDark
              light={
                <AssetUrlInput
                  source="themes.widget.logo_url"
                  label="Logo URL"
                  kind="logo"
                  parse={keepEmptyString}
                  {...styleFallback(brandingLogo, BUILT_IN_ASSETS.logo_url)}
                />
              }
              dark={
                <AssetUrlInput
                  source="themes.widget.logo_url_dark"
                  label="Logo URL (dark)"
                  kind="logo"
                  parse={keepEmptyString}
                  fallbackValue={lightLogo || undefined}
                  fallbackLabel="Using the light logo"
                />
              }
            />
            <div className={twoColumns}>
              <SelectInput
                source="themes.widget.logo_position"
                label="Logo position"
                choices={[
                  { id: "center", name: "Center" },
                  { id: "left", name: "Left" },
                  { id: "right", name: "Right" },
                  { id: "none", name: "None" },
                ]}
              />
              <UnitInput
                source="themes.widget.logo_height"
                label="Logo height"
                unit="px"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Without a dark logo or background image the light one is used.
            </p>
          </Group>

          <Group
            id="widget"
            title="Widget"
            description="The card that holds the login form."
            action={
              <ResetDarkGroupButton keys={COLOR_GROUPS.widget} label="widget" />
            }
          >
            <ColorPairs keys={COLOR_GROUPS.widget} />
            <div className={twoColumns}>
              <UnitInput
                source="themes.borders.widget_border_weight"
                label="Border weight"
                unit="px"
              />
              <UnitInput
                source="themes.borders.widget_corner_radius"
                label="Corner radius"
                unit="px"
              />
            </div>
            <BooleanInput
              source="themes.borders.show_widget_shadow"
              label="Show shadow"
              className="relative"
            />
          </Group>

          <Group
            id="controls"
            title="Buttons and inputs"
            description="Shape and colors of buttons and form fields."
            action={
              <ResetDarkGroupButton
                keys={COLOR_GROUPS.controls}
                label="buttons and inputs"
              />
            }
          >
            <div className={twoColumns}>
              <SelectInput
                source="themes.borders.buttons_style"
                label="Button style"
                choices={shapeChoices}
              />
              <SelectInput
                source="themes.borders.inputs_style"
                label="Input style"
                choices={shapeChoices}
              />
              <UnitInput
                source="themes.borders.button_border_radius"
                label="Button corner radius"
                unit="px"
              />
              <UnitInput
                source="themes.borders.input_border_radius"
                label="Input corner radius"
                unit="px"
              />
              <UnitInput
                source="themes.borders.button_border_weight"
                label="Button border weight"
                unit="px"
              />
              <UnitInput
                source="themes.borders.input_border_weight"
                label="Input border weight"
                unit="px"
              />
            </div>
            <ColorPairs keys={COLOR_GROUPS.controls} />
          </Group>

          <Group
            id="typography"
            title="Typography"
            description="A font file (woff2, woff, ttf, otf) or a stylesheet that defines the ulp-font family."
          >
            <AssetUrlInput
              source="themes.fonts.font_url"
              label="Font URL"
              kind="font"
              parse={keepEmptyString}
              {...styleFallback(brandingFont, BUILT_IN_ASSETS.font_url)}
            />
            <div className={twoColumns}>
              <UnitInput
                source="themes.fonts.reference_text_size"
                label="Base text size"
                unit="px"
              />
              <SelectInput
                source="themes.fonts.links_style"
                label="Link style"
                choices={[
                  { id: "normal", name: "Normal" },
                  { id: "underlined", name: "Underlined" },
                ]}
              />
            </div>
            {/* Two styles per row when the form column is wide enough. A
              container query, since the preview beside the form decides the
              column's width more than the window does. */}
            <div className="@container">
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
                {fontSections.map(({ key, label }) => (
                  <UnitInput
                    key={key}
                    source={`themes.fonts.${key}.size`}
                    boldSource={`themes.fonts.${key}.bold`}
                    label={label}
                    unit="%"
                  />
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Text sizes are a percentage of the base text size.
            </p>
          </Group>

          <Collapsible
            id="auth0-compat"
            title="Auth0 compatibility"
            description="Rarely needed settings kept for compatibility with Auth0 themes."
          >
            <div className={twoColumns}>
              <SelectInput
                source="themes.widget.header_text_alignment"
                label="Header text alignment"
                choices={[
                  { id: "center", name: "Center" },
                  { id: "left", name: "Left" },
                  { id: "right", name: "Right" },
                ]}
              />
              <SelectInput
                source="themes.widget.social_buttons_layout"
                label="Social buttons layout"
                choices={[
                  { id: "bottom", name: "Bottom" },
                  { id: "top", name: "Top" },
                ]}
              />
            </div>
          </Collapsible>
        </div>
      </SchemeFocusContext.Provider>
    </PresetWriteContext.Provider>
  );
}

function PresetSwatches({ preset }: { preset: ThemePreset }) {
  const swatch = (color: string | undefined, bg: string) => (
    <span
      aria-hidden
      className="inline-flex size-4 items-center justify-center rounded-full border"
      style={{ backgroundColor: bg }}
    >
      <span
        className="size-2 rounded-full"
        style={{ backgroundColor: color }}
      />
    </span>
  );
  return swatch(
    preset.colors_dark.primary_button,
    preset.background_color_dark,
  );
}

/**
 * Fills the theme's light and dark colours and page background colours from
 * a preset. Only the form changes; nothing is saved until the user saves.
 */
function ThemePresetPicker() {
  const disabled = useContext(ThemeReadOnlyContext);
  const { setValue } = useFormContext();
  const presetWrite = useContext(PresetWriteContext);
  const { confirm, confirmDialog } = useConfirm();
  const theme = useWatch({ name: "themes" }) as
    | Parameters<typeof findThemePreset>[0]
    | undefined;
  const current = findThemePreset(theme);

  const handlePick = async (id: string) => {
    const preset = THEME_PRESETS.find((p) => p.id === id);
    if (!preset || preset.id === current?.id) return;
    if (!current) {
      const ok = await confirm({
        title: `Use the ${preset.name} colors?`,
        content:
          "Every light and dark color and the page background colors are replaced. Fonts, borders, layout and images stay. Nothing is saved until you click Save.",
        confirmLabel: "Replace colors",
      });
      if (!ok) return;
    }
    if (presetWrite) {
      presetWrite.current = Object.fromEntries(
        coreKeys.map((k) => [k, preset.colors[k]]),
      );
    }
    for (const [path, value] of presetFieldValues(preset)) {
      setValue(path, value, { shouldDirty: true });
    }
  };

  return (
    <Group
      id="presets"
      title="Color preset"
      description="Sets every light and dark color and the page background colors in one go. Fonts, borders, layout and images stay. Adjust the colors below, then save."
    >
      <Select
        value={current?.id ?? ""}
        onValueChange={handlePick}
        disabled={disabled}
      >
        <SelectTrigger className="w-56" aria-label="Color preset">
          <SelectValue placeholder="Start from a color preset…" />
        </SelectTrigger>
        <SelectContent>
          {THEME_PRESETS.map((preset) => (
            <SelectItem key={preset.id} value={preset.id}>
              <PresetSwatches preset={preset} />
              {preset.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {confirmDialog}
    </Group>
  );
}

export function ThemesTab({
  readOnly,
  ...props
}: SchemeControl & { readOnly?: boolean } = {}) {
  const [view, setView] = useState<"form" | "raw">("form");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold">Theme configuration</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Configure the visual theme for your authentication pages. These
            settings control colors, fonts, and layout.
          </p>
        </div>
        <ViewSwitch
          value={view}
          onChange={setView}
          options={[
            { value: "form", label: "Form" },
            { value: "raw", label: "JSON" },
          ]}
        />
      </div>

      <DarkModeOffNotice />

      {/* An inherited theme is read-only until the user customizes it. The
          fieldset disables every form control; `fieldset[data-read-only]` in
          globals.css makes them read as locked. Keep the form fields mounted
          so values persist when toggling views. */}
      <fieldset
        disabled={readOnly}
        data-read-only={readOnly || undefined}
        aria-label={readOnly ? "Inherited theme (read-only)" : undefined}
        className={`m-0 min-w-0 border-0 p-0 ${view === "form" ? "" : "hidden"}`}
      >
        <ThemeReadOnlyContext.Provider value={!!readOnly}>
          <ThemesFormFields {...props} />
        </ThemeReadOnlyContext.Provider>
      </fieldset>
      {/* Outside the fieldset, so Copy JSON works while it is read-only. */}
      {view === "raw" && <ThemesRawEditor readOnly={readOnly} />}
    </div>
  );
}
