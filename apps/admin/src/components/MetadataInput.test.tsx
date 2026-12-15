import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { FormProvider, useForm, type UseFormReturn } from "react-hook-form";
import { RecordContextProvider } from "ra-core";
import type { ReactNode } from "react";
import {
  findDuplicateKey,
  MetadataInput,
  newRow,
  parseJsonObject,
  rowsToObject,
  toMetadataObject,
  toRows,
} from "./MetadataInput";

let form: UseFormReturn<Record<string, unknown>>;

function Harness({
  record,
  children,
}: {
  record: Record<string, unknown>;
  children: ReactNode;
}) {
  form = useForm<Record<string, unknown>>({ defaultValues: record });
  // Reading isDirty during render subscribes to it, as a Save button would;
  // without a subscriber react-hook-form doesn't recompute it.
  const { isDirty } = form.formState;
  return (
    <RecordContextProvider value={{ id: "r1", ...record }}>
      <FormProvider {...form}>
        {children}
        <output data-testid="dirty">{String(isDirty)}</output>
      </FormProvider>
    </RecordContextProvider>
  );
}

const value = () => form.getValues("metadata");
const dirty = () => screen.getByTestId("dirty").textContent;

function renderEditor(
  metadata: unknown,
  props: Partial<Parameters<typeof MetadataInput>[0]> = {},
) {
  return render(
    <Harness record={{ metadata }}>
      <MetadataInput source="metadata" label="Metadata" {...props} />
    </Harness>,
  );
}

async function openJsonTab() {
  // Radix tabs switch on mousedown.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "JSON" }), {
    button: 0,
  });
  return screen.findByRole("textbox", { name: "Metadata" });
}

afterEach(cleanup);

const nested = {
  plan: "pro",
  seats: 3,
  beta: true,
  removed: null,
  address: { city: "Stockholm", tags: ["a", "b"] },
  roles: ["admin"],
};

describe("metadata helpers", () => {
  it("round-trips rows and objects", () => {
    const rows = toRows(nested);
    expect(rows.map((r) => r.kind)).toEqual([
      "string",
      "number",
      "boolean",
      "null",
      "json",
      "json",
    ]);
    expect(rowsToObject(rows).value).toEqual(nested);
  });

  it("treats null, missing and JSON strings as objects", () => {
    expect(toMetadataObject(null)).toEqual({});
    expect(toMetadataObject(undefined)).toEqual({});
    expect(toMetadataObject('{"a":1}')).toEqual({ a: 1 });
  });

  it("flags duplicate and missing keys, and skips blank rows", () => {
    const rows = toRows({ a: "1", b: "2" });
    rows[1].key = "a";
    const blank = newRow();
    const keyless = { ...newRow(), value: "x" };
    const result = rowsToObject([...rows, blank, keyless]);
    expect(result.value).toBeUndefined();
    expect(result.rowErrors[rows[0].id]).toMatch(/more than once/);
    expect(result.rowErrors[rows[1].id]).toMatch(/more than once/);
    expect(result.rowErrors[blank.id]).toBeUndefined();
    expect(result.rowErrors[keyless.id]).toBe("Enter a key");
  });

  it("rejects invalid JSON, non-objects and non-string values when asked", () => {
    expect(parseJsonObject("{oops").error).toMatch(/Invalid JSON/);
    expect(parseJsonObject("[1]").error).toMatch(/JSON object/);
    expect(parseJsonObject("").value).toEqual({});
    expect(
      parseJsonObject('{"a": 1}', { stringValuesOnly: true }).error,
    ).toMatch(/must be a string/);
    expect(
      parseJsonObject('{"tos_uri": "x"}', { hiddenKeys: ["tos_uri"] }).error,
    ).toMatch(/own field/);
  });
});

describe("findDuplicateKey", () => {
  it("finds keys JSON.parse would silently drop, at any depth", () => {
    expect(findDuplicateKey('{"plan":"basic","plan":"pro"}')).toBe("plan");
    expect(findDuplicateKey('{"a":{"b":1,"b":2}}')).toBe("b");
    expect(findDuplicateKey('{"a":{"b":1},"c":{"b":2}}')).toBeUndefined();
    expect(findDuplicateKey('{"a":["a","a"],"b":"a"}')).toBeUndefined();
    expect(findDuplicateKey('{"q\\"":1,"q\\"":2}')).toBe('q"');
    expect(parseJsonObject('{"plan":"basic","plan":"pro"}').error).toMatch(
      /used more than once/,
    );
  });
});

describe("rowsToObject keys", () => {
  it("keeps keys exactly as stored, including __proto__ and spaces", () => {
    const stored = JSON.parse('{"__proto__":{"x":1}," plan ":"pro"}');
    const result = rowsToObject(toRows(stored)).value!;
    expect(Object.keys(result)).toEqual(["__proto__", " plan "]);
    expect(JSON.stringify(result)).toBe(JSON.stringify(stored));
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });
});

describe("MetadataInput", () => {
  it("leaves an untouched value exactly as loaded", async () => {
    const stored = { ...nested, " spaced ": "x", n: 1.5, empty: "" };
    renderEditor(stored);
    await openJsonTab();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Table" }), {
      button: 0,
    });
    await screen.findByLabelText("Key 1");
    // Nothing was committed: same content, same key order, not dirty.
    expect(JSON.stringify(value())).toBe(JSON.stringify(stored));
    expect(dirty()).toBe("false");
  });

  it("is dirty after an edit and pristine again once it is undone", async () => {
    renderEditor({ a: "1" });
    fireEvent.change(screen.getByLabelText("Value 1"), {
      target: { value: "2" },
    });
    await waitFor(() => expect(dirty()).toBe("true"));
    fireEvent.change(screen.getByLabelText("Value 1"), {
      target: { value: "1" },
    });
    await waitFor(() => expect(dirty()).toBe("false"));
  });

  it("is pristine again after adding and removing a row on a null value", async () => {
    renderEditor(null);
    await waitFor(() => expect(value()).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.change(screen.getByLabelText("Key 1"), {
      target: { value: "a" },
    });
    await waitFor(() => expect(dirty()).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    await waitFor(() => expect(dirty()).toBe("false"));
  });

  it("turns a reset to null into an empty object", async () => {
    renderEditor({});
    act(() => form.reset({ metadata: null }));
    await waitFor(() => expect(value()).toEqual({}));
    expect(dirty()).toBe("false");
  });

  it("follows the form value when it is reset from outside", async () => {
    renderEditor({ plan: "basic", note: "old" });
    act(() => form.reset({ metadata: { plan: "pro", note: "old" } }));
    await waitFor(() =>
      expect(screen.getByLabelText("Value 1")).toHaveProperty("value", "pro"),
    );
    fireEvent.change(screen.getByLabelText("Value 2"), {
      target: { value: "new" },
    });
    expect(value()).toEqual({ plan: "pro", note: "new" });
  });

  it("edits a string value and keeps nested values", () => {
    renderEditor(nested);
    expect(screen.getAllByText(/Edit it on the JSON tab/)).toHaveLength(3);

    fireEvent.change(screen.getByLabelText("Value 1"), {
      target: { value: "enterprise" },
    });
    expect(value()).toEqual({ ...nested, plan: "enterprise" });
  });

  it("adds and removes rows", () => {
    renderEditor({ a: "1" });
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.change(screen.getByLabelText("Key 2"), {
      target: { value: "b" },
    });
    fireEvent.change(screen.getByLabelText("Value 2"), {
      target: { value: "2" },
    });
    expect(value()).toEqual({ a: "1", b: "2" });

    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    expect(value()).toEqual({ b: "2" });
    fireEvent.click(screen.getByRole("button", { name: "Remove b" }));
    expect(value()).toEqual({});
  });

  it("stores null as an empty object", async () => {
    renderEditor(null);
    await waitFor(() => expect(value()).toEqual({}));
    expect(dirty()).toBe("false");
  });

  it("shows a duplicate key and leaves the value alone", async () => {
    renderEditor({ a: "1", b: "2" });
    fireEvent.change(screen.getByLabelText("Key 2"), {
      target: { value: "a" },
    });
    expect(
      screen.getAllByText('The key "a" is used more than once'),
    ).toHaveLength(2);
    expect(value()).toEqual({ a: "1", b: "2" });
    await act(() => form.trigger("metadata"));
    expect(form.getFieldState("metadata").invalid).toBe(true);
  });

  it("pastes JSON into the form value and shows it in the table", async () => {
    renderEditor({ a: "1" });
    const textarea = await openJsonTab();
    expect(JSON.parse((textarea as HTMLTextAreaElement).value)).toEqual({
      a: "1",
    });

    fireEvent.change(textarea, {
      target: { value: JSON.stringify(nested) },
    });
    expect(value()).toEqual(nested);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Table" }), {
      button: 0,
    });
    expect(await screen.findByLabelText("Key 6")).toHaveProperty(
      "value",
      "roles",
    );
  });

  it("shows invalid JSON without overwriting the value", async () => {
    renderEditor({ a: "1" });
    const textarea = await openJsonTab();
    fireEvent.change(textarea, { target: { value: '{"a": ' } });
    expect(screen.getByRole("alert").textContent).toMatch(/Invalid JSON/);
    expect(value()).toEqual({ a: "1" });
    // Switching tabs would drop the text, so it waits for a fix.
    expect(
      screen.getByRole("tab", { name: "Table" }).hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.change(textarea, { target: { value: '{"a": "2"}' } });
    expect(
      screen.getByRole("tab", { name: "Table" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(value()).toEqual({ a: "2" });
  });

  it("keeps hidden keys that other fields edit", async () => {
    renderEditor(
      { tos_uri: "https://x", a: "1" },
      { hiddenKeys: ["tos_uri"], stringValuesOnly: true },
    );
    expect(screen.queryByDisplayValue("tos_uri")).toBeNull();
    fireEvent.change(screen.getByLabelText("Value 1"), {
      target: { value: "2" },
    });
    expect(value()).toEqual({ tos_uri: "https://x", a: "2" });

    const textarea = await openJsonTab();
    fireEvent.change(textarea, { target: { value: '{"b": "3"}' } });
    expect(value()).toEqual({ tos_uri: "https://x", b: "3" });
  });
});
