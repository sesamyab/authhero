import { useCallback, useEffect, useState } from "react";
import { useNotify } from "ra-core";
import { ExternalLink, Loader2 } from "lucide-react";
import { useTenantId } from "@/TenantContext";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import Editor from "@monaco-editor/react";
import {
  EDITOR_OPTIONS,
  fitEditorHeight,
  useMonacoTheme,
} from "@/hooks/useMonacoTheme";
import { getApiUrl, getHttpClient, openFullPreview } from "./previewClient";
import {
  STANDARD_TEMPLATE,
  TEMPLATE_PRESETS,
  findPreset,
} from "./templatePresets";
import { withErrorMessage } from "@/utils/errorMessage";
import { httpStatusOf } from "@/utils/httpStatus";
import { useConfirm } from "@/components/useConfirm";
import { Notice } from "@/components/Notice";

/** Matches the widget mount tag in any valid Liquid spelling. */
const WIDGET_TAG_RE = /\{%-?\s*auth0\s*:\s*widget(?:\s[^%]*)?-?%\}/;

interface HttpError {
  message?: string;
}

function isHttpError(err: unknown): err is HttpError {
  return typeof err === "object" && err !== null;
}

export function UniversalLoginTab({
  readOnly,
}: {
  /** An inherited template: viewable, not editable until customized. */
  readOnly?: boolean;
} = {}) {
  const notify = useNotify();
  const tenantId = useTenantId() ?? "";
  const monacoTheme = useMonacoTheme();
  const { confirm, confirmDialog } = useConfirm();

  const [template, setTemplate] = useState("");
  const [originalTemplate, setOriginalTemplate] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchTemplate = useCallback(async () => {
    if (!tenantId) return;

    setLoading(true);
    setError(null);

    try {
      const apiUrl = getApiUrl();
      const httpClient = getHttpClient(tenantId);
      const url = `${apiUrl}/api/v2/branding/templates/universal-login`;

      const response = await httpClient(url, {
        headers: new Headers({ "tenant-id": tenantId }),
      });

      const body =
        response && typeof response === "object" && "json" in response
          ? (response as { json?: { body?: string } }).json?.body
          : undefined;

      if (typeof body === "string") {
        setTemplate(body);
        setOriginalTemplate(body);
      }
    } catch (err: unknown) {
      if (httpStatusOf(err) === 404) {
        setTemplate("");
        setOriginalTemplate("");
      } else {
        setError("Failed to load template");
        console.error("Error fetching template:", err);
      }
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    fetchTemplate();
  }, [fetchTemplate]);

  const handleSave = async () => {
    if (!tenantId) return;
    if (!WIDGET_TAG_RE.test(template)) {
      notify("Template must contain the {%- auth0:widget -%} tag", {
        type: "error",
      });
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const apiUrl = getApiUrl();
      const httpClient = getHttpClient(tenantId);
      await httpClient(`${apiUrl}/api/v2/branding/templates/universal-login`, {
        method: "PUT",
        headers: new Headers({
          "tenant-id": tenantId,
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({ body: template }),
      });

      setOriginalTemplate(template);
      notify("Template saved successfully", { type: "success" });
    } catch (err: unknown) {
      const msg =
        isHttpError(err) && err.message
          ? err.message
          : "Failed to save template";
      setError(msg);
      notify("Failed to save template", { type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleUseDefault = () => setTemplate(STANDARD_TEMPLATE);

  const handleOpenFullPreview = async () => {
    if (!tenantId) return;
    try {
      // Send the current editor body so the preview reflects unsaved edits.
      await openFullPreview({ tenantId, screen: "login", body: template });
    } catch (error) {
      notify(withErrorMessage("Failed to open preview", error), {
        type: "error",
      });
    }
  };

  const hasChanges = template !== originalTemplate;

  /** Put a preset in the editor; asks first before replacing custom work. */
  const handlePickPreset = async (id: string) => {
    const preset = TEMPLATE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    if (template.trim() && !findPreset(template)) {
      const ok = await confirm({
        title: `Replace the template with "${preset.name}"?`,
        content:
          "Your edits in the editor are replaced. Nothing is saved until you click Save.",
        confirmLabel: "Replace",
      });
      if (!ok) return;
    }
    setTemplate(preset.body);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h3 className="text-lg font-semibold">Universal Login page template</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Customize the Universal Login body. AuthHero renders the page shell
          (CSS, dark-mode runtime, background); the template places the widget
          and the header and footer bars around it. The body is rendered with
          Liquid, so you can use variables and <code>{"{% if %}"}</code> logic.
          Use <strong>Start from template</strong> to begin with a ready-made
          layout.
        </p>
      </div>

      <Notice>
        <div className="text-sm font-semibold">Tags</div>
        <ul className="ml-5 mt-2 list-disc space-y-1 text-sm">
          <li>
            <code>{"{% auth0:widget %}"}</code> — the login widget (required).{" "}
            <code>{'surface="none"'}</code> drops the card;{" "}
            <code>{'powered-by="inside"'}</code> puts the trust mark in the
            card.
          </li>
          <li>
            <code>
              {'{% authhero:bar position="top|bottom" %}…{% endauthhero:bar %}'}
            </code>{" "}
            — a header or footer bar. <code>variant</code> is <code>bar</code>{" "}
            (default), <code>band</code>, <code>plain</code> or{" "}
            <code>under</code> (right under the card).
          </li>
          <li>
            Inside a bar: <code>{"{% authhero:logo %}"}</code>,{" "}
            <code>{"{% authhero:legal %}"}</code>,{" "}
            <code>{"{% authhero:powered-by %}"}</code>,{" "}
            <code>{"{% authhero:dark-mode-toggle %}"}</code>,{" "}
            <code>{"{% authhero:language-picker %}"}</code>. Each has a default
            zone (logo and legal start, powered-by center, controls end);
            override with <code>{'zone="start|center|end"'}</code>.
          </li>
          <li>
            <code>{'{% authhero:legal variant="sentence" %}'}</code> — terms and
            privacy as a sentence under the card.
          </li>
          <li>
            <code>{"{% auth0:footer %}"}</code> — the default footer bar in one
            tag.
          </li>
        </ul>
        <p className="mt-3 text-sm">
          Older templates that use the corner chips (the element tags outside a
          bar) still work, but the chips are deprecated: move the tags into a
          bar.
        </p>
        <div className="mt-3 text-sm font-semibold">Migrating from Auth0?</div>
        <p className="mt-1 text-sm">
          Paste a full HTML document (with <code>{"<html>"}</code> and{" "}
          <code>{"{%- auth0:head -%}"}</code>) and it renders as the whole page
          instead of the fixed shell — your document owns its layout and CSS,
          and <code>{"{%- auth0:head -%}"}</code> injects the widget script and
          styles it needs.
        </p>
        <a
          href="https://auth0.com/docs/authenticate/login/auth0-universal-login/new-experience/universal-login-page-templates"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-block text-sm text-primary underline"
        >
          Learn more about page templates
        </a>
      </Notice>

      {error && <Notice tone="danger">{error}</Notice>}

      <section className="flex flex-col gap-3 rounded-md border bg-card p-3">
        <div className="text-sm font-medium">Template</div>
        {/* An inherited template is dimmed like the locked theme fields;
            it can still be scrolled and copied from. */}
        <div
          className={`overflow-hidden rounded-md border ${readOnly ? "opacity-60" : ""}`}
        >
          <Editor
            // Fits the template plus a few empty lines to type into, so a
            // short template doesn't leave a tall empty editor.
            height={fitEditorHeight(template, {
              min: 160,
              max: 520,
              extraLines: 3,
            })}
            language="liquid"
            theme={monacoTheme}
            value={template}
            onChange={(value) => setTemplate(value ?? "")}
            options={{
              ...EDITOR_OPTIONS,
              readOnly,
              domReadOnly: readOnly,
              ariaLabel: "Template body",
            }}
          />
        </div>

        <div className="relative flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={handleSave}
            disabled={readOnly || saving || !template || !hasChanges}
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Saving…
              </>
            ) : (
              "Save Template"
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleOpenFullPreview}
          >
            <ExternalLink className="size-4" />
            Open full preview
          </Button>
          <Select
            value={findPreset(template)?.id ?? ""}
            onValueChange={handlePickPreset}
            disabled={readOnly}
          >
            <SelectTrigger className="w-56" aria-label="Start from template">
              <SelectValue placeholder="Start from template…" />
            </SelectTrigger>
            <SelectContent>
              {TEMPLATE_PRESETS.map((preset) => (
                <SelectItem key={preset.id} value={preset.id}>
                  {preset.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!template && !readOnly && (
            <Button type="button" variant="outline" onClick={handleUseDefault}>
              Use default template
            </Button>
          )}
          {hasChanges && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setTemplate(originalTemplate)}
              disabled={saving}
            >
              Discard Changes
            </Button>
          )}
        </div>

        {hasChanges && (
          <p className="text-xs text-yellow-600 dark:text-yellow-400">
            You have unsaved changes
          </p>
        )}
      </section>

      <section className="rounded-md border bg-card p-3">
        <div className="text-sm font-medium">Template variables</div>
        <ul className="ml-5 mt-2 list-disc space-y-1 text-sm text-muted-foreground">
          <li>
            <code>{"{{ branding.logo_url }}"}</code> — Your logo URL
          </li>
          <li>
            <code>{"{{ branding.colors.primary }}"}</code> — Primary color
          </li>
          <li>
            <code>{"{{ client.name }}"}</code> — Application name
          </li>
          <li>
            <code>{"{{ prompt.screen.name }}"}</code> — Current screen name
          </li>
          <li>
            <code>{"{{ locale }}"}</code> — Active language code
          </li>
          <li>
            <code>{"{{ page.has_background_image }}"}</code> — true when a
            background image is set
          </li>
          <li>
            <code>{"{{ page.dark_mode }}"}</code> — <code>auto</code> /{" "}
            <code>light</code> / <code>dark</code>
          </li>
          <li>
            <code>{"{{ page.layout }}"}</code> — <code>left</code> /{" "}
            <code>center</code> / <code>right</code>
          </li>
        </ul>
      </section>
      {confirmDialog}
    </div>
  );
}
