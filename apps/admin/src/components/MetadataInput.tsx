import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useInput, useRecordContext } from "ra-core";
import { useFormContext } from "react-hook-form";
import { Check, Copy, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type MetadataObject = Record<string, unknown>;

export type MetadataRowKind = "string" | "number" | "boolean" | "null" | "json";

export interface MetadataRow {
  id: number;
  key: string;
  kind: MetadataRowKind;
  /** The value for string, boolean, null and json rows. */
  value: unknown;
  /** What the user typed in a number row; parsed when committed. */
  text?: string;
}

export interface MetadataOptions {
  /** Keys edited by other inputs on the page: hidden here and kept as they are. */
  hiddenKeys?: readonly string[];
  /** Only string values are allowed (Auth0's client_metadata). */
  stringValuesOnly?: boolean;
}

export const isPlainObject = (value: unknown): value is MetadataObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value as an object: null and missing become `{}`, a JSON string is parsed. */
export function toMetadataObject(value: unknown): MetadataObject {
  if (isPlainObject(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // Not JSON: nothing to show.
    }
  }
  return {};
}

function kindOf(value: unknown): MetadataRowKind {
  if (value === null) return "null";
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "json";
}

let nextRowId = 1;

export function newRow(): MetadataRow {
  return { id: nextRowId++, key: "", kind: "string", value: "" };
}

export function toRows(
  value: MetadataObject,
  options: MetadataOptions = {},
): MetadataRow[] {
  const hidden = new Set(options.hiddenKeys ?? []);
  return Object.entries(value)
    .filter(([key]) => !hidden.has(key))
    .map(([key, v]) => {
      const kind = kindOf(v);
      return {
        id: nextRowId++,
        key,
        kind,
        value: v,
        text: kind === "number" ? String(v) : undefined,
      };
    });
}

export interface RowsResult {
  value?: MetadataObject;
  /** Errors by row id. */
  rowErrors: Record<number, string>;
}

/**
 * The visible rows as an object. A row with neither key nor value is skipped,
 * so an added but unused row doesn't block saving.
 */
export function rowsToObject(
  rows: MetadataRow[],
  options: MetadataOptions = {},
): RowsResult {
  const hidden = new Set(options.hiddenKeys ?? []);
  const rowErrors: Record<number, string> = {};
  const seen = new Map<string, number>();
  // Entries, not assignments: `out["__proto__"] = x` would set the prototype.
  const out: Array<[string, unknown]> = [];

  for (const row of rows) {
    // Keys are kept exactly as typed or stored, never trimmed.
    const key = row.key;
    if (!key.trim()) {
      const blank =
        row.kind === "string"
          ? row.value === ""
          : row.kind === "number" && !row.text?.trim();
      if (!blank) rowErrors[row.id] = "Enter a key";
      continue;
    }
    if (hidden.has(key)) {
      rowErrors[row.id] = `"${key}" is set by its own field on this page`;
      continue;
    }
    const first = seen.get(key);
    if (first !== undefined) {
      rowErrors[first] ??= `The key "${key}" is used more than once`;
      rowErrors[row.id] = `The key "${key}" is used more than once`;
      continue;
    }
    seen.set(key, row.id);

    if (row.kind === "number") {
      const text = row.text?.trim() ?? "";
      const n = Number(text);
      if (!text || !Number.isFinite(n)) {
        rowErrors[row.id] = "Enter a number";
        continue;
      }
      out.push([key, n]);
    } else {
      out.push([key, row.value]);
    }
  }

  return Object.keys(rowErrors).length
    ? { rowErrors }
    : { value: Object.fromEntries(out), rowErrors };
}

export function formatJson(value: MetadataObject): string {
  return JSON.stringify(value, null, 2);
}

/** Parse the JSON tab's text. Empty text is an empty object. */
export function parseJsonObject(
  text: string,
  options: MetadataOptions = {},
): { value?: MetadataObject; error?: string } {
  if (!text.trim()) return { value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { error: `Invalid JSON: ${(e as Error).message}` };
  }
  if (!isPlainObject(parsed)) {
    return { error: 'Metadata must be a JSON object, like {"key": "value"}' };
  }
  const duplicate = findDuplicateKey(text);
  if (duplicate !== undefined) {
    return { error: `The key "${duplicate}" is used more than once` };
  }
  const hidden = (options.hiddenKeys ?? []).filter((k) => k in parsed);
  if (hidden.length) {
    return {
      error: `${hidden.map((k) => `"${k}"`).join(", ")} ${hidden.length > 1 ? "are" : "is"} set by ${hidden.length > 1 ? "their own fields" : "its own field"} on this page`,
    };
  }
  if (options.stringValuesOnly) {
    const bad = Object.entries(parsed).find(([, v]) => typeof v !== "string");
    if (bad)
      return {
        error: `"${bad[0]}" must be a string: values here are text only`,
      };
  }
  return { value: parsed };
}

/**
 * The first key that appears twice in one object of valid JSON text, at any
 * depth. JSON.parse keeps only the last one, so this reads the text itself.
 */
export function findDuplicateKey(text: string): string | undefined {
  // One entry per open container: the keys seen so far, or null for an array.
  const stack: Array<Set<string> | null> = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      stack.push(new Set());
      expectKey = true;
    } else if (c === "[") {
      stack.push(null);
      expectKey = false;
    } else if (c === "}" || c === "]") {
      stack.pop();
      expectKey = false;
    } else if (c === ",") {
      expectKey = stack[stack.length - 1] != null;
    } else if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (expectKey) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        const keys = stack[stack.length - 1]!;
        if (keys.has(key)) return key;
        keys.add(key);
        expectKey = false;
      }
      i = end;
    }
  }
  return undefined;
}

/** The visible value merged back with the hidden keys of the current one. */
export function mergeHidden(
  visible: MetadataObject,
  current: MetadataObject,
  hiddenKeys: readonly string[] = [],
): MetadataObject {
  return Object.fromEntries([
    ...hiddenKeys
      .filter((key) => Object.hasOwn(current, key))
      .map((key): [string, unknown] => [key, current[key]]),
    ...Object.entries(visible),
  ]);
}

function withoutHidden(
  value: MetadataObject,
  hiddenKeys: readonly string[] = [],
): MetadataObject {
  if (!hiddenKeys.length) return value;
  const hidden = new Set(hiddenKeys);
  return Object.fromEntries(
    Object.entries(value).filter(([k]) => !hidden.has(k)),
  );
}

export interface MetadataInputProps extends MetadataOptions {
  source: string;
  label: ReactNode;
  helperText?: ReactNode;
  className?: string;
}

type Mode = "table" | "json";

/**
 * Edits a metadata object: a key-value table for everyday edits and a JSON tab
 * to paste or copy the whole object. Nested objects and arrays are shown
 * read-only in the table and edited on the JSON tab, so they are never lost.
 * Input that can't be saved (invalid JSON, a duplicate or missing key) is
 * shown inline and leaves the form value as it was, and blocks saving.
 */
export function MetadataInput({
  source,
  label,
  helperText,
  className,
  hiddenKeys,
  stringValuesOnly,
}: MetadataInputProps) {
  const options: MetadataOptions = { hiddenKeys, stringValuesOnly };
  const errorRef = useRef<string | undefined>(undefined);
  const { field } = useInput({
    source,
    validate: () => errorRef.current,
  });
  const { getValues, resetField, trigger } = useFormContext();
  const record = useRecordContext();
  const id = useId();

  const current = () => toMetadataObject(getValues(source));
  const visible = () => withoutHidden(current(), hiddenKeys);

  const [mode, setMode] = useState<Mode>("table");
  const [rows, setRows] = useState<MetadataRow[]>(() =>
    toRows(toMetadataObject(field.value), options),
  );
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [jsonText, setJsonText] = useState(() =>
    formatJson(withoutHidden(toMetadataObject(field.value), hiddenKeys)),
  );
  const [jsonError, setJsonError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const hasError = !!jsonError || Object.keys(rowErrors).length > 0;

  const setError = (error: string | undefined) => {
    if (errorRef.current === error) return;
    errorRef.current = error;
    void trigger(source);
  };

  // The visible value the editor last loaded or committed, as JSON. When the
  // form value differs, it changed from outside (a refetch or a reset).
  const shownRef = useRef<string>("");

  const reseed = (next: Mode) => {
    shownRef.current = JSON.stringify(visible());
    setRows(toRows(current(), options));
    setRowErrors({});
    setJsonText(formatJson(visible()));
    setJsonError(undefined);
    setError(undefined);
    setMode(next);
  };

  // Reseed when the record changes.
  useEffect(() => {
    reseed(mode);
  }, [source, record?.id]);

  // Follow the form value when it changes from outside, so rows built from an
  // older value are never committed over it. Input with an error is a draft
  // the user is still fixing: keep it rather than discard it silently.
  const visibleJson = JSON.stringify(
    withoutHidden(toMetadataObject(field.value), hiddenKeys),
  );
  useEffect(() => {
    // A null (or legacy JSON string), stored or set by a reset, becomes an
    // object without marking the form dirty, so saving never sends null.
    // Depends on field.value too: a reset from {} to null keeps visibleJson.
    if (!isPlainObject(field.value)) {
      // resetField moves the baseline too, so adding and then removing a
      // row returns the form to pristine. The value is not an object yet, so
      // there is no edit here to lose.
      resetField(source, { defaultValue: toMetadataObject(field.value) });
    }
    if (visibleJson !== shownRef.current && !errorRef.current) reseed(mode);
  }, [visibleJson, field.value]);

  const commit = (visibleValue: MetadataObject) => {
    shownRef.current = JSON.stringify(visibleValue);
    field.onChange(mergeHidden(visibleValue, current(), hiddenKeys));
  };

  const updateRows = (next: MetadataRow[]) => {
    setRows(next);
    const result = rowsToObject(next, options);
    setRowErrors(result.rowErrors);
    if (result.value) {
      setError(undefined);
      commit(result.value);
    } else {
      setError(Object.values(result.rowErrors)[0]);
    }
  };

  const updateRow = (rowId: number, patch: Partial<MetadataRow>) =>
    updateRows(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));

  const updateJson = (text: string) => {
    setJsonText(text);
    const result = parseJsonObject(text, options);
    setJsonError(result.error);
    setError(result.error);
    if (result.value) commit(result.value);
  };

  const copy = async () => {
    await navigator.clipboard?.writeText(jsonText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Tabs
        value={mode}
        onValueChange={(next) => reseed(next as Mode)}
        className="gap-2"
      >
        <div className="flex items-center justify-between gap-2">
          <Label id={`${id}-label`}>{label}</Label>
          <TabsList aria-label="Editor" className="h-8">
            {/* Switching tabs reloads both from the form value, so input that
                can't be saved yet would be lost: fix it first. */}
            <TabsTrigger
              value="table"
              className="text-xs"
              disabled={hasError && mode !== "table"}
              title={hasError ? "Fix the error to switch" : undefined}
            >
              Table
            </TabsTrigger>
            <TabsTrigger
              value="json"
              className="text-xs"
              disabled={hasError && mode !== "json"}
              title={hasError ? "Fix the error to switch" : undefined}
            >
              JSON
            </TabsTrigger>
          </TabsList>
        </div>
        {helperText && (
          <div
            data-slot="form-description"
            className="text-muted-foreground text-sm"
          >
            {helperText}
          </div>
        )}

        <TabsContent value="table" className="flex flex-col gap-2">
          {rows.length === 0 && (
            <p className="text-muted-foreground text-sm">No metadata yet.</p>
          )}
          {rows.map((row, i) => (
            <div key={row.id} className="flex flex-col gap-1">
              <div className="flex items-start gap-2">
                <Input
                  value={row.key}
                  placeholder="Key"
                  aria-label={`Key ${i + 1}`}
                  aria-invalid={!!rowErrors[row.id]}
                  onChange={(e) => updateRow(row.id, { key: e.target.value })}
                  className="bg-background w-2/5 max-w-56 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <ValueEditor
                    row={row}
                    index={i}
                    onChange={(patch) => updateRow(row.id, patch)}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${row.key || `row ${i + 1}`}`}
                  title="Remove"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() =>
                    updateRows(rows.filter((r) => r.id !== row.id))
                  }
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
              {rowErrors[row.id] && (
                <p
                  data-slot="form-message"
                  className="text-destructive text-sm"
                >
                  {rowErrors[row.id]}
                </p>
              )}
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRows([...rows, newRow()])}
            >
              <Plus className="size-4" aria-hidden />
              Add row
            </Button>
          </div>
        </TabsContent>

        <TabsContent value="json" className="flex flex-col gap-2">
          <div className="relative">
            <Textarea
              value={jsonText}
              onChange={(e) => updateJson(e.target.value)}
              aria-labelledby={`${id}-label`}
              aria-invalid={!!jsonError}
              spellCheck={false}
              className="bg-background min-h-40 pr-12 font-mono text-xs"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute top-1 right-1"
              aria-label={copied ? "Copied" : "Copy JSON"}
              title="Copy JSON"
              onClick={copy}
            >
              {copied ? (
                <Check className="size-4" aria-hidden />
              ) : (
                <Copy className="size-4" aria-hidden />
              )}
            </Button>
          </div>
          {jsonError && (
            <p
              data-slot="form-message"
              role="alert"
              className="text-destructive text-sm"
            >
              {jsonError}
            </p>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ValueEditor({
  row,
  index,
  onChange,
}: {
  row: MetadataRow;
  index: number;
  onChange: (patch: Partial<MetadataRow>) => void;
}) {
  const label = `Value ${index + 1}`;
  switch (row.kind) {
    case "string":
      return (
        <Input
          value={row.value as string}
          placeholder="Value"
          aria-label={label}
          onChange={(e) => onChange({ value: e.target.value })}
          className="bg-background"
        />
      );
    case "number":
      return (
        <Input
          value={row.text ?? ""}
          inputMode="decimal"
          aria-label={label}
          onChange={(e) => onChange({ text: e.target.value })}
          className="bg-background"
        />
      );
    case "boolean":
      return (
        <div className="flex h-9 items-center gap-2 text-sm">
          <Switch
            checked={row.value === true}
            aria-label={label}
            onCheckedChange={(checked) => onChange({ value: checked })}
          />
          {row.value ? "true" : "false"}
        </div>
      );
    case "null":
      return (
        <ReadOnlyValue hint="Empty (null). Edit it on the JSON tab.">
          null
        </ReadOnlyValue>
      );
    case "json":
      return (
        <ReadOnlyValue
          hint={`${Array.isArray(row.value) ? "A list" : "Nested values"}. Edit it on the JSON tab.`}
        >
          {JSON.stringify(row.value, null, 2)}
        </ReadOnlyValue>
      );
  }
}

function ReadOnlyValue({ children, hint }: { children: string; hint: string }) {
  return (
    <div className="flex flex-col gap-1">
      <pre className="bg-muted max-h-40 overflow-auto rounded-md border px-3 py-2 font-mono text-xs">
        {children}
      </pre>
      <div
        data-slot="form-description"
        className="text-muted-foreground text-sm"
      >
        {hint}
      </div>
    </div>
  );
}
