import { useEffect, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import Editor from "@monaco-editor/react";
import { Button } from "@/components/ui/button";
import { EDITOR_OPTIONS, useMonacoTheme } from "@/hooks/useMonacoTheme";

function stringifyThemes(value: unknown): string {
  if (value === undefined || value === null) return "{}";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "{}";
  }
}

/**
 * Raw JSON view of the `themes` object. Lets you copy the whole theme and edit
 * it as JSON. Writes back into the shared form state, so the structured Themes
 * tab and the live preview stay in sync.
 */
export function ThemesRawEditor({ readOnly }: { readOnly?: boolean } = {}) {
  const { setValue } = useFormContext();
  const themes = useWatch({ name: "themes" });

  // Seed the editor once from form state; the editor is the source of truth
  // while this view is mounted.
  const [text, setText] = useState(() => stringifyThemes(themes));
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const monacoTheme = useMonacoTheme();

  // Follow changes made outside the editor (Cancel resets the form). Typing
  // only changes the form's theme to what the text parses to, and invalid
  // text doesn't change it at all, so any other change came from outside.
  useEffect(() => {
    let current: unknown;
    try {
      current = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      current = undefined;
    }
    if (JSON.stringify(current) !== JSON.stringify(themes ?? {})) {
      setText(stringifyThemes(themes));
      setError(null);
    }
  }, [themes]);

  const handleChange = (value: string | undefined) => {
    const next = value ?? "";
    setText(next);
    setCopied(false);
    if (next.trim() === "") {
      setValue("themes", {}, { shouldDirty: true });
      setError(null);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(next);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        setError("Themes must be a JSON object");
        return;
      }
      setValue("themes", parsed, { shouldDirty: true });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid JSON");
    }
  };

  const handleCopy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {readOnly
            ? "The full theme as JSON."
            : "Edit the full theme as JSON. Changes sync with the form fields and preview; invalid JSON is not applied until fixed."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
          {copied ? "Copied" : "Copy JSON"}
        </Button>
      </div>
      {/* An inherited theme is dimmed like the locked form fields; it can
          still be scrolled and copied from. */}
      <div
        className={`overflow-hidden rounded-md border ${readOnly ? "opacity-60" : ""}`}
      >
        <Editor
          height={520}
          language="json"
          theme={monacoTheme}
          value={text}
          onChange={handleChange}
          options={{ ...EDITOR_OPTIONS, readOnly, domReadOnly: readOnly }}
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
