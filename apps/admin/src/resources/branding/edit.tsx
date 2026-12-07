import { useState } from "react";
import { useRecordContext } from "ra-core";
import { useWatch } from "react-hook-form";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  BooleanInput,
  Edit,
  SelectInput,
  SimpleForm,
  TextInput,
} from "@/components/admin";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { ColorInput } from "./color-input";
import { AssetUrlInput } from "./asset-url-input";
import {
  BUILT_IN_ASSETS,
  BUILT_IN_PAGE_BACKGROUND_COLOR,
  BUILT_IN_PRIMARY_COLOR,
  builtInAssetsApply,
  usesBuiltInColor,
} from "./built-in";
import { getInheritance, getPath } from "./inheritance";
import { ThemesTab, UniversalLoginLink } from "./themes-tab";
import { transformBranding } from "./transform";
import { UniversalLoginTab } from "./universal-login-tab";
import { BrandingPreview } from "./preview";
import { RawJsonTab } from "@/common/RawJsonTab";
import {
  BrandingSharingField,
  InheritedLabel,
  InheritedRowNotice,
} from "./inherited-field";

const keepEmptyString = (v: string | null | undefined) => v ?? "";

/** The built-in colour shown while an empty field uses it. */
function builtInSwatch(builtIn: boolean, color: string) {
  return builtIn
    ? { effectiveValue: color, effectiveLabel: "Default", clearable: true }
    : {};
}

function PageBackgroundFields({ builtIn }: { builtIn: boolean }) {
  const type = useWatch({ name: "colors.page_background.type" }) as
    | string
    | undefined;
  const isGradient = type === "linear-gradient" || type === "gradient";

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <div className="text-sm font-medium">Page Background</div>
      <SelectInput
        source="colors.page_background.type"
        label="Type"
        choices={[
          { id: "solid", name: "Solid" },
          { id: "linear-gradient", name: "Gradient" },
        ]}
      />
      <ColorInput
        source="colors.page_background.start"
        {...builtInSwatch(builtIn, BUILT_IN_PAGE_BACKGROUND_COLOR)}
        label={
          <InheritedLabel source="colors.page_background.start">
            {isGradient ? "Start color" : "Color"}
          </InheritedLabel>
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
          <TextInput
            source="colors.page_background.angle_deg"
            label="Gradient angle (deg)"
            type="number"
          />
        </>
      )}
    </div>
  );
}

function StyleTab() {
  const darkMode = useWatch({ name: "dark_mode" }) as string | null | undefined;
  // Empty asset fields show the built-in AuthHero asset the login page uses
  // for them; empty colours show the built-in theme's while no theme is set.
  const record = useRecordContext();
  // From the stored record, not the live form value, so the switch stays
  // put (and the click can be undone) after it is turned back on.
  const lockStored = record?.dark_mode_toggle === false;
  const builtInPrimary = usesBuiltInColor(record, "colors.primary");
  const builtInPageBackground = usesBuiltInColor(
    record,
    "colors.page_background.start",
  );
  const builtInAssets = builtInAssetsApply(record);
  const inheritedBranding = getInheritance(record)?.inherited.branding;
  // A theme's logo and font win over the branding's (and the built-in ones).
  const themeLogo = useWatch({ name: "themes.widget.logo_url" }) as
    | string
    | undefined;
  const themeFont = useWatch({ name: "themes.fonts.font_url" }) as
    | string
    | undefined;
  // What an empty field renders as: the control plane's value (after a
  // Clear), else the built-in asset.
  const fallback = (path: string, url: string, themeOverride?: string) => {
    if (themeOverride) return {};
    const inherited = getPath(inheritedBranding, path);
    if (typeof inherited === "string" && inherited !== "") {
      return { fallbackValue: inherited, fallbackLabel: "Inherited" };
    }
    return builtInAssets
      ? { fallbackValue: url, fallbackLabel: "AuthHero default" }
      : {};
  };
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <BrandingSharingField />
      <ColorInput
        source="colors.primary"
        {...builtInSwatch(builtInPrimary, BUILT_IN_PRIMARY_COLOR)}
        label={
          <InheritedLabel source="colors.primary">Primary color</InheritedLabel>
        }
      />
      <PageBackgroundFields builtIn={builtInPageBackground} />
      <div className="flex flex-col gap-4 rounded-md border p-3">
        <div className="text-sm font-medium">Assets</div>
        <p className="text-xs text-muted-foreground">
          When a theme exists it wins: the logo and page background below are
          only used where the Themes tab leaves them empty. Edit light and dark
          variants of the logo and background on the Themes tab.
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
      <div className="flex flex-col gap-4 rounded-md border p-3">
        <div className="text-sm font-medium">Color scheme</div>
        <SelectInput
          source="dark_mode"
          label={<InheritedLabel source="dark_mode">Dark mode</InheritedLabel>}
          emptyText="Off (light only)"
          helperText="Off by default: the login page is light and has no theme switch. Turn it on to offer a dark scheme, and check its dark colors under Themes."
          choices={[
            { id: "auto", name: "On, follow the visitor's system" },
            { id: "light", name: "On, start light" },
            { id: "dark", name: "On, start dark" },
          ]}
        />
        {/* Also shown for a stored `false` with dark mode off, so a lock
            set earlier stays visible and can be undone. */}
        {(darkMode || lockStored) && (
          <BooleanInput
            source="dark_mode_toggle"
            label="Let visitors choose light or dark"
            // Unset means enabled while dark mode is on, matching the server.
            // BooleanInput otherwise defaults a missing value to false.
            defaultValue={true}
            helperText="When off, the scheme is locked: the scheme above always applies, even for visitors who chose before, and the theme switch is hidden."
          />
        )}
        <p className="text-xs text-muted-foreground">
          To only hide the theme switch and keep visitors&apos; choices, remove
          it from the{" "}
          <UniversalLoginLink>Universal Login template</UniversalLoginLink>.
        </p>
      </div>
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
          dark card; set one under Themes &gt; Page &gt; Logo URL (dark).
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
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            <TabsTrigger value="style">Style</TabsTrigger>
            <TabsTrigger value="themes">Themes</TabsTrigger>
            <TabsTrigger value="universal-login">Universal Login</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="style" className="mt-4">
            <StyleTab />
          </TabsContent>
          <TabsContent value="themes" className="mt-4">
            <InheritedRowNotice kind="theme" />
            <ThemesTab onSchemeChange={setScheme} />
          </TabsContent>
          <TabsContent value="universal-login" className="mt-4">
            <InheritedRowNotice kind="template" />
            <UniversalLoginTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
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

export function BrandingEdit() {
  return (
    <Edit
      mutationMode="pessimistic"
      redirect={false}
      title="Branding"
      transform={transformBranding}
    >
      <SimpleForm className="max-w-none">
        <BrandingFormContent />
      </SimpleForm>
    </Edit>
  );
}
