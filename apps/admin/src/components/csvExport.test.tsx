import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CoreAdminContext,
  ListBase,
  testDataProvider,
  useListContext,
} from "ra-core";
import type { ReactNode } from "react";
import { ExportMenu } from "@/components/ExportMenu";
import { BulkExportButton } from "@/components/admin/bulk-export-button";
import { ExportButton } from "@/components/admin/export-button";

const records = [
  {
    id: "client-1",
    name: "My app",
    client_secret: "s3cr3t-value-123456",
    credentials: { api_key: "key-123456789", region: "eu" },
  },
];

const createObjectURL = vi.fn((_blob: Blob) => "blob:csv");

beforeEach(() => {
  createObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function SelectRows() {
  const { onSelect, selectedIds } = useListContext();
  return (
    <button type="button" onClick={() => onSelect(["client-1"])}>
      {selectedIds.length} selected
    </button>
  );
}

function renderInList(children: ReactNode) {
  const dataProvider = testDataProvider({
    getList: vi.fn().mockResolvedValue({ data: records, total: 1 }),
    getMany: vi.fn().mockResolvedValue({ data: records }),
  });
  render(
    <CoreAdminContext dataProvider={dataProvider}>
      <ListBase resource="clients">
        <SelectRows />
        {children}
      </ListBase>
    </CoreAdminContext>,
  );
}

async function downloadedCsv() {
  await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
  const blob = createObjectURL.mock.calls[0][0];
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

function expectMasked(csv: string) {
  expect(csv).toContain("My app");
  expect(csv).toContain("s3cr••••••••");
  expect(csv).toContain("key-••••••••");
  expect(csv).toContain("eu");
  expect(csv).not.toContain("s3cr3t-value-123456");
  expect(csv).not.toContain("key-123456789");
}

describe("CSV export", () => {
  it("masks secrets in the list's Export menu", async () => {
    renderInList(<ExportMenu />);
    const trigger = screen.getByRole("button", { name: /export/i });
    await waitFor(() => expect(trigger).toHaveProperty("disabled", false));

    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /download csv/i }),
    );

    expectMasked(await downloadedCsv());
  });

  it("masks secrets when exporting the selected rows", async () => {
    renderInList(<BulkExportButton />);
    fireEvent.click(screen.getByRole("button", { name: "0 selected" }));
    await screen.findByRole("button", { name: "1 selected" });

    fireEvent.click(screen.getByRole("button", { name: /export/i }));

    expectMasked(await downloadedCsv());
  });

  it("masks secrets in ExportButton", async () => {
    renderInList(<ExportButton />);
    const button = screen.getByRole("button", { name: /export/i });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));

    fireEvent.click(button);

    expectMasked(await downloadedCsv());
  });
});
