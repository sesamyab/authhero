import { useCallback } from "react";
import {
  fetchRelatedRecords,
  useDataProvider,
  useListContext,
  useNotify,
  type RaRecord,
} from "ra-core";
import { ChevronDown, Copy, Download, FileJson, Sheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyJson, downloadJson } from "@/components/JsonActionsButton";
import { getErrorMessage } from "@/utils/errorMessage";
import { maskingExporter } from "@/utils/maskSecrets";

/**
 * One Export menu for a list page, in place of separate Export (CSV) and JSON
 * buttons. The CSV holds every row matching the filters (up to
 * `maxResults`), as react-admin's ExportButton does; the JSON items work on
 * what the table shows: the selected rows, else the current page.
 */
export function ExportMenu({ maxResults = 1000 }: { maxResults?: number }) {
  const { data, selectedIds, resource, isPending, getData, exporter } =
    useListContext();
  const dataProvider = useDataProvider();
  const notify = useNotify();

  const selected = new Set(selectedIds);
  const rows: RaRecord[] =
    selected.size > 0
      ? (data ?? []).filter((record) => selected.has(record.id))
      : (data ?? []);
  const scope = selected.size > 0 ? "selected" : "on this page";
  const filename = `${resource}-${new Date().toISOString().replace(/[:.]/g, "-")}`;

  const handleCsv = useCallback(() => {
    if (!getData || !exporter) return;
    getData({ maxResults })
      .then((all) =>
        maskingExporter(exporter)(
          all,
          fetchRelatedRecords(dataProvider),
          dataProvider,
          resource,
        ),
      )
      .catch((error: unknown) =>
        notify(getErrorMessage(error, "Could not export"), { type: "error" }),
      );
  }, [getData, exporter, maxResults, dataProvider, resource, notify]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={isPending}>
          <Download />
          Export
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {exporter ? (
          <>
            <DropdownMenuItem onSelect={handleCsv}>
              <Sheet />
              Download CSV
              <span className="ml-auto pl-4 text-xs text-muted-foreground">
                all rows
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          JSON · {rows.length} {rows.length === 1 ? "row" : "rows"} {scope}
        </DropdownMenuLabel>
        <DropdownMenuItem
          disabled={rows.length === 0}
          onSelect={() => downloadJson(rows, filename)}
        >
          <FileJson />
          Download JSON
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={rows.length === 0}
          onSelect={() => copyJson(rows, notify)}
        >
          <Copy />
          Copy JSON
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
