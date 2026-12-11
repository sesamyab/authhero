import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useInput } from "ra-core";
import { Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Profile fields the SAML strategy maps by default, plus `user_id`. */
export const KNOWN_FIELDS = [
  "email",
  "given_name",
  "family_name",
  "name",
  "user_id",
];

export interface FieldsMapRow {
  key: number;
  field: string;
  names: string[];
  /** False for a stored value the editor can't show (not a string or list). */
  editable: boolean;
  /** The stored entry; written back unchanged while the row is untouched. */
  original?: { field: string; value: unknown };
  touched: boolean;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function rowsFromFieldsMap(value: unknown): FieldsMapRow[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([field, stored], key) => {
    const editable = typeof stored === "string" || isStringList(stored);
    return {
      key,
      field,
      names:
        typeof stored === "string"
          ? [stored]
          : isStringList(stored)
            ? [...stored]
            : [],
      editable,
      original: { field, value: stored },
      touched: false,
    };
  });
}

/**
 * The `fieldsMap` the rows stand for, or `null` when there are none, so the
 * connection form's null-stripping drops the key and the server removes it.
 * Rows that were not changed keep their stored value exactly, including a
 * one-item list, an empty string and values the editor cannot show.
 */
export function fieldsMapFromRows(
  rows: FieldsMapRow[],
): Record<string, unknown> | null {
  const result: Record<string, unknown> = {};
  for (const row of rows) {
    if (!row.touched && row.original) {
      result[row.original.field] = row.original.value;
      continue;
    }
    const field = row.field.trim();
    const names = row.names.map((n) => n.trim()).filter(Boolean);
    if (!field || names.length === 0) continue;
    const wasList = Array.isArray(row.original?.value);
    result[field] = names.length === 1 && !wasList ? names[0] : names;
  }
  return Object.keys(result).length ? result : null;
}

/** Why the rows can't be saved, or undefined when they can. */
export function validateFieldsMapRows(
  rows: FieldsMapRow[],
): string | undefined {
  const seen = new Set<string>();
  for (const row of rows) {
    const field =
      !row.touched && row.original ? row.original.field : row.field.trim();
    if (row.touched && row.editable) {
      if (!field) return "Each mapping needs a profile field.";
      if (!row.names.some((n) => n.trim())) {
        return `Add at least one SAML attribute for ${field}, or remove the row.`;
      }
    }
    if (seen.has(field)) return `${field} is mapped more than once.`;
    seen.add(field);
  }
  return undefined;
}

function preventSubmit(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") event.preventDefault();
}

/**
 * Editor for a `samlp` connection's `options.fieldsMap`: profile field → SAML
 * attribute name(s). Lives in the connection form like any other input.
 */
export function FieldsMapInput() {
  const [rows, setRows] = useState<FieldsMapRow[]>([]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const { field, fieldState } = useInput({
    source: "options.fieldsMap",
    // Keep null as null: the default format turns it into "", which would
    // read as a reset and drop rows still being typed.
    format: (value: unknown) => value,
    parse: (value: unknown) => value,
    // Read through the ref: the form keeps the rule from an earlier render.
    validate: () => validateFieldsMapRows(rowsRef.current),
  });
  const nextKey = useRef(0);
  const lastEmitted = useRef<string | null>(null);

  // Load the rows from the form value, and again when the form is reset to a
  // value this editor did not write (e.g. after a save or a reload).
  const serialized = JSON.stringify(field.value ?? null);
  useEffect(() => {
    if (serialized === lastEmitted.current) return;
    const loaded = rowsFromFieldsMap(field.value);
    nextKey.current = loaded.length;
    lastEmitted.current = serialized;
    setRows(loaded);
    // Keyed on the serialized value: only a change of it reloads the rows.
  }, [serialized]);

  const update = (next: FieldsMapRow[]) => {
    setRows(next);
    rowsRef.current = next;
    const value = fieldsMapFromRows(next);
    lastEmitted.current = JSON.stringify(value);
    field.onChange(value);
  };

  const changeRow = (key: number, change: Partial<FieldsMapRow>) =>
    update(
      rows.map((row) =>
        row.key === key ? { ...row, ...change, touched: true } : row,
      ),
    );

  const addRow = () => {
    const key = nextKey.current++;
    update([
      ...rows,
      { key, field: "", names: [""], editable: true, touched: true },
    ]);
  };

  return (
    <div className="flex flex-col gap-2">
      <Label>Attribute Mapping</Label>
      <p className="text-sm text-muted-foreground">
        Optional. Which SAML attributes fill each profile field; the first one
        present in the assertion wins. A mapping for <code>email</code>,{" "}
        <code>given_name</code>, <code>family_name</code> or <code>name</code>{" "}
        replaces the built-in defaults (common claim URIs, LDAP OIDs and
        friendly names). <code>user_id</code> chooses where the user id comes
        from unless User ID Attribute is set; the NameID can be named as{" "}
        <code>
          http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier
        </code>
        . Other fields are added to the user&apos;s profile.
      </p>
      <datalist id="saml-fields-map-fields">
        {KNOWN_FIELDS.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {rows.map((row, index) => (
        <div
          key={row.key}
          className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-start"
          data-testid="fields-map-row"
        >
          {row.editable ? (
            <>
              <Input
                aria-label={`Profile field ${index + 1}`}
                className="sm:w-48"
                list="saml-fields-map-fields"
                placeholder="email"
                value={row.field}
                onChange={(event) =>
                  changeRow(row.key, { field: event.target.value })
                }
                onKeyDown={preventSubmit}
              />
              <div className="flex flex-1 flex-col gap-2">
                {row.names.map((name, nameIndex) => (
                  <div key={nameIndex} className="flex gap-2">
                    <Input
                      aria-label={`SAML attribute ${index + 1}.${nameIndex + 1}`}
                      placeholder="SAML attribute name"
                      value={name}
                      onChange={(event) =>
                        changeRow(row.key, {
                          names: row.names.map((n, i) =>
                            i === nameIndex ? event.target.value : n,
                          ),
                        })
                      }
                      onKeyDown={preventSubmit}
                    />
                    {row.names.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove SAML attribute ${index + 1}.${nameIndex + 1}`}
                        onClick={() =>
                          changeRow(row.key, {
                            names: row.names.filter((_, i) => i !== nameIndex),
                          })
                        }
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                ))}
                <div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      changeRow(row.key, { names: [...row.names, ""] })
                    }
                  >
                    <Plus className="h-4 w-4" />
                    Fallback attribute
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col gap-1 text-sm">
              <code>{row.field}</code>
              <span className="text-muted-foreground">
                Stored value kept as it is (not a name or list of names):{" "}
                <code className="break-all">
                  {JSON.stringify(row.original?.value)}
                </code>
              </span>
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove mapping ${index + 1}`}
            onClick={() => update(rows.filter((r) => r.key !== row.key))}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" variant="outline" size="sm" onClick={addRow}>
          <Plus className="h-4 w-4" />
          Add mapping
        </Button>
      </div>
      {fieldState.error?.message && (
        <p className="text-sm text-destructive" role="alert">
          {fieldState.error.message}
        </p>
      )}
    </div>
  );
}
