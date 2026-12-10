import { useEffect, useState } from "react";
import { useRecordContext } from "ra-core";
import { useFormContext, useWatch } from "react-hook-form";
import { CircleX, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Breadcrumb,
  BreadcrumbPage,
  Edit,
  FormToolbar,
  SaveButton,
  SimpleForm,
  TextInput,
} from "@/components/admin";
import { SelectInput } from "./select-input";
import { UnitInput } from "./unit-input";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { ColorInput } from "./color-input";
import { AssetUrlInput, discardPendingUploads } from "./asset-url-input";
import {
  BUILT_IN_ASSETS,
  BUILT_IN_PAGE_BACKGROUND_COLOR,
  BUILT_IN_PRIMARY_COLOR,
  builtInAssetsApply,
  usesBuiltInColor,
} from "./built-in";
import {
  BUILT_IN_KEY,
  INHERITANCE_KEY,
  OWN_KEY,
  getInheritance,
  getOwn,
  getPath,
} from "./inheritance";
import { ThemesTab } from "./themes-tab";
import { darkModeChoice, type DarkModeChoice } from "./dark-mode";
import { transformBranding } from "./transform";
import { UniversalLoginTab } from "./universal-login-tab";
import { BrandingPreview } from "./preview";
import { JsonOutput } from "@/common/JsonOutput";
import {
  BrandingSharingField,
  InheritedLabel,
  InheritedRowNotice,
  useInheritsRow,
  useThemeLabel,
  useThemeSource,
} from "./inherited-field";

const keepEmptyString = (v: string | null | undefined) => v ?? "";

/** The built-in colour shown while an empty field uses it. */
function builtInSwatch(builtIn: boolean, color: string) {
  return builtIn
    ? { effectiveValue: color, effectiveLabel: "Default", clearable: true }
    : {};
}

/**
 * The theme's value shown in a Style colour field it overrides (a theme wins
 * over branding at runtime), with a note when the field's own value is unused.
 */
function themeSwatch(
  themeValue: string | undefined,
  ownValue: string | undefined,
  what: string,
  themeLabel: string,
  inheritedFrom?: string,
) {
  if (!themeValue) return undefined;
  const theme = inheritedFrom
    ? `the ${what} of the theme inherited from ${inheritedFrom}`
    : `the theme's ${what}`;
  return {
    effectiveValue: themeValue,
    effectiveLabel: themeLabel,
    helperText: ownValue
      ? `Not used: ${theme} wins. Change it on the Theme tab.`
      : `${theme.charAt(0).toUpperCase()}${theme.slice(1)}. Change it on the Theme tab.`,
  };
}

function PageBackgroundFields({ builtIn }: { builtIn: boolean }) {
  const [type, themeColor, themeImage, start] = useWatch({
    name: [
      "colors.page_background.type",
      "themes.page_background.background_color",
      "themes.page_background.background_image_url",
      "colors.page_background.start",
    ],
  }) as (string | undefined)[];
  const inheritedStart = getPath(
    getInheritance(useRecordContext())?.inherited.branding,
    "colors.page_background.start",
  );
  const isGradient = type === "linear-gradient" || type === "gradient";
  const startLabel = isGradient ? "Start color" : "Color";
  const themeLabel = useThemeLabel();
  const { inherited: themeInherited, from } = useThemeSource();
  // As at runtime: the tenant's own background wins over an inherited theme.
  const ownStart = !!start && start !== inheritedStart;
  const ownWins = themeInherited && ownStart && !!(themeColor || themeImage);
  const themeWins = !!(themeColor || themeImage) && !ownWins;
  // While the theme's colour wins and the tenant has no start colour of its
  // own, the field shows the theme's and an "Inherited" pill is beside the point.
  const plainStartLabel = !!themeColor && themeWins && !ownStart;

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <div className="text-sm font-medium">Page background</div>
      {ownWins && (
        <p className="text-xs text-muted-foreground">
          This tenant&apos;s page background wins over the one in {from}
          &apos;s theme.
        </p>
      )}
      {themeWins && (
        <p className="text-xs text-muted-foreground">
          {from
            ? `The page background of the theme inherited from ${from}`
            : "The theme's page background"}
          {themeImage ? " (with its background image)" : ""} is used. Change it
          on the Theme tab; the values below only apply where the theme leaves
          it empty.
        </p>
      )}
      <SelectInput
        source="colors.page_background.type"
        label="Type"
        emptyText="Solid"
        choices={[
          { id: "solid", name: "Solid" },
          { id: "linear-gradient", name: "Gradient" },
        ]}
      />
      <ColorInput
        source="colors.page_background.start"
        {...(themeColor && themeWins
          ? { effectiveValue: themeColor, effectiveLabel: themeLabel }
          : themeWins
            ? {}
            : builtInSwatch(builtIn, BUILT_IN_PAGE_BACKGROUND_COLOR))}
        label={
          plainStartLabel ? (
            startLabel
          ) : (
            <InheritedLabel source="colors.page_background.start">
              {startLabel}
            </InheritedLabel>
          )
        }
      />
      {isGradient && (
        <>
          <ColorInput
            source="colors.page_background.end"
            label={
              <InheritedLabel source="colors.page_background.end">
                End color
              </InheritedLabel>
            }
          />
          <UnitInput
            source="colors.page_background.angle_deg"
            label="Gradient angle"
            unit="°"
          />
        </>
      )}
    </div>
  );
}

/**
 * One select for both `dark_mode` and `dark_mode_toggle`. The "On" choices
 * let visitors switch scheme; the "Always" ones lock it, which also hides the
 * theme switch from the page template. "Always light" is stored as a locked
 * light scheme (`light` + toggle off) rather than an unset `dark_mode`, which
 * a child tenant would fill from its control plane's scheme.
 */
const CHECK_DARK = " Check the dark colors under Theme.";
/** What the selected colour scheme does, under the select. */
const DARK_MODE_HELP: Record<DarkModeChoice, string> = {
  off: "No dark scheme and no theme switch. The On choices add a switch so visitors can pick light or dark; the other Always choices lock the scheme.",
  auto: `Follows the visitor's system, with a theme switch to change it.${CHECK_DARK}`,
  light: `Starts light, with a theme switch to change it.${CHECK_DARK}`,
  dark: `Starts dark, with a theme switch to change it.${CHECK_DARK}`,
  "always-auto": `Follows the visitor's system, with no theme switch.${CHECK_DARK}`,
  "always-dark": `Always dark, with no theme switch.${CHECK_DARK}`,
};

function DarkModeSelect() {
  const toggle = useWatch({ name: "dark_mode_toggle" }) as
    | boolean
    | null
    | undefined;
  const darkMode = useWatch({ name: "dark_mode" }) as string | null | undefined;
  const choice = darkModeChoice(darkMode, toggle);
  const { setValue } = useFormContext();
  return (
    <SelectInput
      source="dark_mode"
      label={<InheritedLabel source="dark_mode">Color scheme</InheritedLabel>}
      emptyValue="off"
      format={(v: string | null | undefined) => darkModeChoice(v, toggle)}
      parse={(v: DarkModeChoice) =>
        v === "off" ? "light" : v.replace(/^always-/, "")
      }
      onChange={(v: string) => {
        setValue("dark_mode_toggle", v !== "off" && !v.startsWith("always-"), {
          shouldDirty: true,
        });
      }}
      helperText={DARK_MODE_HELP[choice]}
      choices={[
        { id: "off", name: "Always light" },
        { id: "auto", name: "On, follow the visitor's system" },
        { id: "light", name: "On, start light" },
        { id: "dark", name: "On, start dark" },
        { id: "always-auto", name: "Always follow the visitor's system" },
        { id: "always-dark", name: "Always dark" },
      ]}
    />
  );
}

function StyleTab() {
  // Empty asset fields show the built-in AuthHero asset the login page uses
  // for them; empty colours show the built-in theme's while no theme is set.
  const record = useRecordContext();
  const builtInPrimary = usesBuiltInColor(record, "colors.primary");
  const builtInPageBackground = usesBuiltInColor(
    record,
    "colors.page_background.start",
  );
  const builtInAssets = builtInAssetsApply(record);
  const inheritance = getInheritance(record);
  const inheritedBranding = inheritance?.inherited.branding;
  const inheritedFrom = inheritance?.control_plane_tenant_id ?? undefined;
  // A theme's logo and font win over the branding's (and the built-in ones).
  const themeLogo = useWatch({ name: "themes.widget.logo_url" }) as
    | string
    | undefined;
  const themeFont = useWatch({ name: "themes.fonts.font_url" }) as
    | string
    | undefined;
  const favicon = useWatch({ name: "favicon_url" }) as string | undefined;
  const poweredBy = useWatch({ name: "powered_by_logo_url" }) as
    | string
    | undefined;
  const [themePrimary, primary] = useWatch({
    name: ["themes.colors.primary_button", "colors.primary"],
  }) as (string | undefined)[];
  // The tenant's own primary, not one it shows because it inherits it.
  const ownPrimary =
    primary && primary !== getPath(inheritedBranding, "colors.primary")
      ? primary
      : undefined;
  const themeLabel = useThemeLabel();
  const { inherited: themeInherited, from: themeFrom } = useThemeSource();
  // As at runtime: the tenant's own primary wins over an inherited theme.
  const ownPrimaryWins = themeInherited && !!ownPrimary && !!themePrimary;
  const primarySwatch = ownPrimaryWins
    ? undefined
    : themeSwatch(
        themePrimary,
        ownPrimary,
        "primary button color",
        themeLabel,
        themeFrom,
      );
  // What an empty field renders as: the theme's value, else the control
  // plane's (after a Clear), else the built-in asset.
  const fallback = (path: string, url: string, themeOverride?: string) => {
    if (themeOverride) {
      return { fallbackValue: themeOverride, fallbackLabel: themeLabel };
    }
    const inherited = getPath(inheritedBranding, path);
    if (typeof inherited === "string" && inherited !== "") {
      return { fallbackValue: inherited, fallbackLabel: "Inherited" };
    }
    return builtInAssets
      ? { fallbackValue: url, fallbackLabel: "AuthHero default" }
      : {};
  };
  // What a cleared dark image falls back to: the control plane's dark one,
  // while the tenant has no light one of its own (as at runtime, and as the
  // dark field's Inherited label says).
  const inheritedDark = (
    light: string,
    dark: string,
    lightValue: string | undefined,
  ) => {
    const value = getPath(inheritedBranding, dark);
    if (typeof value !== "string" || value === "") return undefined;
    const ownLight =
      !!lightValue &&
      (lightValue !== getPath(inheritedBranding, light) ||
        lightValue === getPath(inheritance?.own_branding, light));
    return ownLight
      ? undefined
      : { fallbackValue: value, fallbackLabel: "Inherited" };
  };
  // Else an empty dark favicon shows the light one in dark mode.
  const lightFavicon =
    favicon ||
    fallback("favicon_url", BUILT_IN_ASSETS.favicon_url).fallbackValue;
  const darkFaviconFallback =
    inheritedDark("favicon_url", "favicon_url_dark", favicon) ??
    (lightFavicon
      ? {
          fallbackValue: lightFavicon,
          fallbackLabel: "Using the light favicon",
        }
      : {});
  // An empty dark powered-by logo shows the light one in dark mode, or the
  // AuthHero dark mark next to the AuthHero light one.
  const lightPoweredBy =
    poweredBy ||
    fallback("powered_by_logo_url", BUILT_IN_ASSETS.powered_by_logo_url)
      .fallbackValue;
  const darkPoweredByFallback =
    inheritedDark(
      "powered_by_logo_url",
      "powered_by_logo_url_dark",
      poweredBy,
    ) ??
    (lightPoweredBy === BUILT_IN_ASSETS.powered_by_logo_url
      ? {
          fallbackValue: BUILT_IN_ASSETS.powered_by_logo_url_dark,
          fallbackLabel: "AuthHero default",
        }
      : lightPoweredBy
        ? {
            fallbackValue: lightPoweredBy,
            fallbackLabel: "Using the light logo",
          }
        : {});
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <BrandingSharingField />
      <div className="flex flex-col gap-4 rounded-md border p-3">
        <div className="text-sm font-medium">Colors</div>
        <ColorInput
          source="colors.primary"
          {...(primarySwatch ??
            (ownPrimaryWins
              ? {
                  helperText: `Wins over the primary button color of ${themeFrom}'s theme.`,
                }
              : builtInSwatch(builtInPrimary, BUILT_IN_PRIMARY_COLOR)))}
          label={
            // While the theme's colour wins, an inherited branding primary
            // is beside the point: the field shows the theme's.
            primarySwatch && !ownPrimary ? (
              "Primary color"
            ) : (
              <InheritedLabel source="colors.primary">
                Primary color
              </InheritedLabel>
            )
          }
        />
        <DarkModeSelect />
      </div>
      <PageBackgroundFields builtIn={builtInPageBackground} />
      <div className="flex flex-col gap-4 rounded-md border p-3">
        <div className="text-sm font-medium">Assets</div>
        <p className="text-xs text-muted-foreground">
          The dark logo and the background images are edited on the Theme tab.
        </p>
        <AssetUrlInput
          source="favicon_url"
          label={
            <InheritedLabel source="favicon_url">Favicon URL</InheritedLabel>
          }
          kind="favicon"
          {...fallback("favicon_url", BUILT_IN_ASSETS.favicon_url)}
          parse={keepEmptyString}
        />
        <AssetUrlInput
          source="favicon_url_dark"
          label={
            <InheritedLabel source="favicon_url_dark">
              Favicon URL (dark)
            </InheritedLabel>
          }
          kind="favicon"
          {...darkFaviconFallback}
          parse={keepEmptyString}
        />
        <AssetUrlInput
          source="logo_url"
          label={<InheritedLabel source="logo_url">Logo URL</InheritedLabel>}
          kind="logo"
          {...fallback("logo_url", BUILT_IN_ASSETS.logo_url, themeLogo)}
          parse={keepEmptyString}
        />
        <AssetUrlInput
          source="powered_by_logo_url"
          label={
            <InheritedLabel source="powered_by_logo_url">
              Powered-by logo URL
            </InheritedLabel>
          }
          kind="powered_by_logo"
          {...fallback(
            "powered_by_logo_url",
            BUILT_IN_ASSETS.powered_by_logo_url,
          )}
          parse={keepEmptyString}
        />
        <AssetUrlInput
          source="powered_by_logo_url_dark"
          label={
            <InheritedLabel source="powered_by_logo_url_dark">
              Powered-by logo URL (dark)
            </InheritedLabel>
          }
          kind="powered_by_logo"
          {...darkPoweredByFallback}
          parse={keepEmptyString}
        />
        <TextInput
          source="powered_by_logo_link_url"
          label={
            <InheritedLabel source="powered_by_logo_link_url">
              Powered-by logo link
            </InheritedLabel>
          }
          placeholder={
            lightPoweredBy === BUILT_IN_ASSETS.powered_by_logo_url
              ? "https://www.authhero.net"
              : "https://"
          }
          helperText={
            lightPoweredBy === BUILT_IN_ASSETS.powered_by_logo_url
              ? "Opens in a new tab. Empty: the AuthHero mark links to www.authhero.net."
              : "Opens in a new tab. Empty: the logo is not a link."
          }
          parse={keepEmptyString}
        />
        <AssetUrlInput
          source="font.url"
          label={<InheritedLabel source="font.url">Font URL</InheritedLabel>}
          kind="font"
          {...fallback("font.url", BUILT_IN_ASSETS.font_url, themeFont)}
          parse={keepEmptyString}
        />
      </div>
      <div className="flex flex-col gap-4 rounded-md border p-3">
        <div className="text-sm font-medium">Legal links</div>
        <p className="text-xs text-muted-foreground">
          Default terms and privacy links shown on the login page. An
          application can override them with its own terms of service and
          privacy policy URLs.
          {inheritedFrom &&
            ` They are not inherited from ${inheritedFrom}: each tenant sets its own.`}
        </p>
        <TextInput
          source="terms_url"
          label="Terms of service URL"
          parse={keepEmptyString}
        />
        <TextInput
          source="privacy_url"
          label="Privacy policy URL"
          parse={keepEmptyString}
        />
      </div>
    </div>
  );
}

/**
 * The branding as the tenant stores it: without the form's bookkeeping and,
 * for a tenant that inherits, without the values it inherits.
 */
function BrandingRawJson() {
  const record = useRecordContext();
  if (!record) return null;
  const inheritance = getInheritance(record);
  const {
    [INHERITANCE_KEY]: _inheritance,
    [OWN_KEY]: _own,
    [BUILT_IN_KEY]: _builtIn,
    ...stored
  } = record;
  // A theme the tenant doesn't store (inherited, or the built-in default
  // the API fills in) is left out.
  const ownsTheme = getOwn(record)?.theme !== false;
  const { themes, ...storedBranding } = stored;
  const data = {
    ...(inheritance
      ? { id: record.id, ...inheritance.own_branding }
      : storedBranding),
    ...(ownsTheme ? { themes } : {}),
  };
  return (
    <div className="flex flex-col gap-2">
      {inheritance && (
        <p className="text-xs text-muted-foreground">
          What this tenant stores. Values it inherits from{" "}
          {inheritance.control_plane_tenant_id} are left out.
        </p>
      )}
      <JsonOutput data={data} filename="branding" />
    </div>
  );
}

/** The preview plus a hint when the dark preview reuses the light logo. */
function PreviewColumn({
  scheme,
  onSchemeChange,
}: {
  scheme: "light" | "dark";
  onSchemeChange: (s: "light" | "dark") => void;
}) {
  const [themeLogo, logoDark, brandingLogo] = useWatch({
    name: ["themes.widget.logo_url", "themes.widget.logo_url_dark", "logo_url"],
  }) as (string | undefined)[];
  const reusesLightLogo =
    scheme === "dark" && !logoDark && !!(themeLogo || brandingLogo);
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="min-h-0 flex-1">
        <BrandingPreview
          colorScheme={scheme}
          onColorSchemeChange={onSchemeChange}
        />
      </div>
      {reusesLightLogo && (
        <p role="note" className="text-xs text-muted-foreground">
          The dark preview uses the light logo. A dark logo is hard to see on a
          dark card; set one under Theme &gt; Page &gt; Logo URL (dark).
        </p>
      )}
    </div>
  );
}

function BrandingFormContent() {
  // One scheme for both: the theme form edits it, the preview shows it.
  const [scheme, setScheme] = useState<"light" | "dark">("light");
  // Below `lg` there is no room for the side column, so the preview is
  // stacked under the tabs behind a toggle instead.
  const [showStackedPreview, setShowStackedPreview] = useState(false);
  // An inherited theme or template is read-only until "Customize".
  const [customizeTheme, setCustomizeTheme] = useState(false);
  const [customizeTemplate, setCustomizeTemplate] = useState(false);
  const inheritsTheme = useInheritsRow("theme");
  const inheritsTemplate = useInheritsRow("template");
  // Back to inheriting (after "Reset to inherited"): lock the tab again.
  useEffect(() => {
    if (inheritsTheme) setCustomizeTheme(false);
  }, [inheritsTheme]);
  const themeLocked = inheritsTheme && !customizeTheme;
  const templateLocked = inheritsTemplate && !customizeTemplate;
  return (
    <div className="flex w-full gap-6 [&_input:not([type=color])]:bg-white dark:[&_input:not([type=color])]:bg-input/30 [&_button[data-slot=select-trigger]]:bg-white dark:[&_button[data-slot=select-trigger]]:bg-input/30 [&_div.rounded-md.border.p-3]:bg-white dark:[&_div.rounded-md.border.p-3]:bg-transparent dark:[&_.text-muted-foreground]:text-foreground/80 dark:[&_div.border]:border-foreground/25 dark:[&_input]:border-foreground/30 dark:[&_button[data-slot=select-trigger]]:border-foreground/30 [&_h3]:text-foreground [&_h4]:text-foreground [&_label]:text-foreground">
      <div className="min-w-0 flex-1">
        <div className="mb-4 flex flex-col gap-3 lg:hidden">
          <Button
            type="button"
            variant="outline"
            className="self-start"
            aria-expanded={showStackedPreview}
            onClick={() => setShowStackedPreview((v) => !v)}
          >
            {showStackedPreview ? (
              <EyeOff className="size-4" />
            ) : (
              <Eye className="size-4" />
            )}
            {showStackedPreview ? "Hide preview" : "Show preview"}
          </Button>
          {showStackedPreview && (
            <div className="h-[560px] w-full max-w-[420px]">
              <PreviewColumn scheme={scheme} onSchemeChange={setScheme} />
            </div>
          )}
        </div>
        <UrlTabs defaultValue="style">
          <TabsList className="h-auto max-w-full justify-start overflow-x-auto">
            <TabsTrigger value="style">Style</TabsTrigger>
            <TabsTrigger value="themes">Theme</TabsTrigger>
            <TabsTrigger value="universal-login">Universal Login</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="style" className="mt-4">
            <StyleTab />
          </TabsContent>
          <TabsContent value="themes" className="mt-4">
            <InheritedRowNotice
              kind="theme"
              locked={themeLocked}
              onCustomize={() => setCustomizeTheme(true)}
            />
            <ThemesTab onSchemeChange={setScheme} readOnly={themeLocked} />
          </TabsContent>
          <TabsContent value="universal-login" className="mt-4">
            <InheritedRowNotice
              kind="template"
              locked={templateLocked}
              onCustomize={() => setCustomizeTemplate(true)}
            />
            <UniversalLoginTab readOnly={templateLocked} />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <BrandingRawJson />
          </TabsContent>
        </UrlTabs>
      </div>
      <aside className="hidden w-[380px] shrink-0 lg:block">
        <div className="sticky top-4 h-[calc(100vh-6rem)]">
          <PreviewColumn scheme={scheme} onSchemeChange={setScheme} />
        </div>
      </aside>
    </div>
  );
}

/**
 * The save bar. Branding is a singleton with no list to go back to, so
 * Cancel discards the edits instead of navigating back.
 */
function BrandingToolbar() {
  const { reset } = useFormContext();
  return (
    <FormToolbar>
      <div className="flex flex-row justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          className="cursor-pointer"
          onClick={() => {
            discardPendingUploads();
            reset();
          }}
        >
          <CircleX />
          Cancel
        </Button>
        <SaveButton />
      </div>
    </FormToolbar>
  );
}

export function BrandingEdit() {
  return (
    <Edit
      mutationMode="pessimistic"
      redirect={false}
      title="Branding"
      transform={transformBranding}
      // Branding is a per-tenant singleton with no DELETE endpoint, so the
      // default Delete action only produced a 404.
      actions={false}
      // A singleton has no list to go back to and its id ("branding") means
      // nothing to the user, so the breadcrumb is just the page name.
      disableBreadcrumb
    >
      <Breadcrumb>
        <BreadcrumbPage>Branding</BreadcrumbPage>
      </Breadcrumb>
      <SimpleForm className="max-w-none" toolbar={<BrandingToolbar />}>
        <BrandingFormContent />
      </SimpleForm>
    </Edit>
  );
}
