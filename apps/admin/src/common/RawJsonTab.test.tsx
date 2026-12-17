import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RecordContextProvider, ResourceContextProvider } from "ra-core";
import { RawJsonTab } from "./RawJsonTab";

vi.mock("@monaco-editor/react", () => ({
  default: ({ value }: { value: string }) => (
    <pre data-testid="editor">{value}</pre>
  ),
}));

vi.mock("@/hooks/useMonacoTheme", () => ({
  EDITOR_OPTIONS: {},
  fitEditorHeight: () => 120,
  useMonacoTheme: () => "vs",
}));

const CLIENT_SECRET = "s3cr3t-value-123456";

const record = {
  id: "client-1",
  name: "My app",
  client_secret: CLIENT_SECRET,
  client_secret_hint: "s3cr••••••••",
};

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
  writeText.mockClear();
  Object.assign(navigator, { clipboard: { writeText } });
});

afterEach(cleanup);

function renderTab() {
  render(
    <ResourceContextProvider value="clients">
      <RecordContextProvider value={record}>
        <RawJsonTab />
      </RecordContextProvider>
    </ResourceContextProvider>,
  );
}

const expected = {
  ...record,
  client_secret: "s3cr••••••••",
};

describe("RawJsonTab", () => {
  it("shows the record with secrets masked", () => {
    renderTab();

    const shown = screen.getByTestId("editor").textContent ?? "";
    expect(shown).not.toContain(CLIENT_SECRET);
    expect(JSON.parse(shown)).toEqual(expected);
  });

  it("copies the masked JSON", async () => {
    renderTab();

    fireEvent.keyDown(screen.getByRole("button", { name: "JSON" }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy JSON" }));

    expect(writeText).toHaveBeenCalledWith(JSON.stringify(expected, null, 2));
    expect(record.client_secret).toBe(CLIENT_SECRET);
  });
});
