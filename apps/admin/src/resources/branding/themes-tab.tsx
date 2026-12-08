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
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
  RotateCcw,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  TextInput,
  NumberInput,
  BooleanInput,
  SelectInput,
} from "@/components/admin";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ColorInput } from "./color-input";
import { AssetUrlInput } from "./asset-url-input";
import { ThemesRawEditor } from "./themes-raw";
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

/** A field's light and dark value side by side. */
function LightDark({ light, dark }: { light: ReactNode; dark: ReactNode }) {
  const onFocusScheme = useContext(SchemeFocusContext);
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div onFocusCapture={() => onFocusScheme("light")}>{light}</div>
      <div onFocusCapture={() => onFocusScheme("dark")}>{dark}</div>
    </div>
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
        <ColorInput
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
      aria-label={`Reset ${label} dark colors to default`}
      onClick={() => {
        for (const k of keys) {
          if (getValues(`themes.colors_dark.${k}`)) {
            setValue(`themes.colors_dark.${k}`, "", { shouldDirty: true });
          }
        }
      }}
    >
      <RotateCcw className="mr-2 h-4 w-4" />
      Reset dark to default
    </Button>
  );
}

/**
 * While a dependent colour (button label, focus, hover, header, input
 * colours ...) still holds what the previous core would have derived, keep it
 * in step with the core. A dependent the user has set to something else is
 * left alone.
 */
function useFollowCore() {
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
    if (!before) return;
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
  }, [values, getValues, setValue]);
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
    <Alert className="border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-50">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription className="text-sky-900 dark:text-sky-100">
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
      </AlertDescription>
    </Alert>
  );
}

/** Opens the Universal Login tab of the branding page. */
export function UniversalLoginLink({ children }: { children: ReactNode }) {
  const [, setSearchParams] = useSearchParams();
  return (
    <button
      type="button"
      className="text-primary underline"
      onClick={() =>
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set("tab", "universal-login");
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
      <button
        type="button"
        className="flex items-center gap-2 text-left text-base font-semibold"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={`theme-${id}`}
      >
        {open ? (
          <ChevronDown className="h-4 w-4" />
        ) : (
          <ChevronRight className="h-4 w-4" />
        )}
        {title}
      </button>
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
  useFollowCore();
  // Both read before combining, so the hooks run in the same order always.
  const themeLogo = useWatch({ name: "themes.widget.logo_url" }) as
    | string
    | undefined;
  const brandingLogo = useWatch({ name: "logo_url" }) as string | undefined;
  const record = useRecordContext();
  const lightLogo =
    themeLogo ||
    brandingLogo ||
    (builtInAssetsApply(record) ? BUILT_IN_ASSETS.logo_url : undefined);
  const pageBackground = useWatch({ name: "themes.page_background" }) as
    | {
        background_color?: string;
        background_image_url?: string;
        background_image_url_dark?: string;
      }
    | undefined;

  return (
    <SchemeFocusContext.Provider value={(s) => onSchemeChange?.(s)}>
      <div className="flex max-w-3xl flex-col gap-6">
        <TextInput source="themes.displayName" label="Display Name" />

        <ContrastWarnings scheme="light" />
        <ContrastWarnings scheme="dark" />

        <Group
          id="colors"
          title="Colors"
          description={
            <>
              Each field shows its light value with its dark value next to it.
              Dark values are only used once dark mode is turned on under Style
              &gt; Color scheme. An empty dark field uses the AuthHero dark
              theme; nothing is derived from the light colors, so set the dark
              values that go with your brand. Dark values are an AuthHero
              extension and are ignored by Auth0.
            </>
          }
          action={
            <ResetDarkGroupButton keys={COLOR_GROUPS.general} label="general" />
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
              <UniversalLoginLink>Universal Login template</UniversalLoginLink>.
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
              <ColorInput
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
          <SelectInput
            source="themes.page_background.logo_placement"
            label="Logo placement"
            helperText="Header bar leaves the logo to the Universal Login template, which can place it above the card. None hides the widget logo and the header-bar logo; a logo the template puts in a bar itself stays until it is removed from the template."
            choices={[
              { id: "widget", name: "Inside widget (default)" },
              { id: "chip", name: "Header bar (from the template)" },
              { id: "none", name: "None" },
            ]}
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
            <NumberInput
              source="themes.widget.logo_height"
              label="Logo height"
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
            <NumberInput
              source="themes.borders.widget_border_weight"
              label="Border weight"
            />
            <NumberInput
              source="themes.borders.widget_corner_radius"
              label="Corner radius"
            />
          </div>
          <BooleanInput
            source="themes.borders.show_widget_shadow"
            label="Show shadow"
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
            <NumberInput
              source="themes.borders.button_border_radius"
              label="Button corner radius"
            />
            <NumberInput
              source="themes.borders.input_border_radius"
              label="Input corner radius"
            />
            <NumberInput
              source="themes.borders.button_border_weight"
              label="Button border weight"
            />
            <NumberInput
              source="themes.borders.input_border_weight"
              label="Input border weight"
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
          />
          <div className={twoColumns}>
            <NumberInput
              source="themes.fonts.reference_text_size"
              label="Base text size"
              helperText="In pixels. The sizes below are a percentage of it."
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
          {fontSections.map(({ key, label }) => (
            <div key={key} className="flex flex-col gap-2">
              <div className="text-sm font-medium">{label}</div>
              <div className={twoColumns}>
                <NumberInput
                  source={`themes.fonts.${key}.size`}
                  label="Size (%)"
                />
                <BooleanInput
                  source={`themes.fonts.${key}.bold`}
                  label="Bold"
                />
              </div>
            </div>
          ))}
        </Group>

        <Group id="other" title="Other">
          <SelectInput
            source="themes.colors.captcha_widget_theme"
            label="Captcha theme"
            choices={[
              { id: "auto", name: "Auto" },
              { id: "dark", name: "Dark" },
              { id: "light", name: "Light" },
            ]}
          />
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
  );
}

export function ThemesTab(props: SchemeControl = {}) {
  const [view, setView] = useState<"form" | "raw">("form");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold">Theme Configuration</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Configure the visual theme for your authentication pages. These
            settings control colors, fonts, and layout.
          </p>
        </div>
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={(value) => {
            if (value === "form" || value === "raw") setView(value);
          }}
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="form">Form</ToggleGroupItem>
          <ToggleGroupItem value="raw">JSON</ToggleGroupItem>
        </ToggleGroup>
      </div>

      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          The theme is the source of truth for the login page. Its logo, page
          background, primary color and fonts win over the matching values on
          the Style tab, which are only used for fields the theme leaves empty.
          Favicon and &quot;powered by&quot; logo are only set on the Style tab.
        </AlertDescription>
      </Alert>

      {/* Keep the form fields mounted so values persist when toggling views. */}
      <div className={view === "form" ? undefined : "hidden"}>
        <ThemesFormFields {...props} />
      </div>
      {view === "raw" && <ThemesRawEditor />}
    </div>
  );
}
