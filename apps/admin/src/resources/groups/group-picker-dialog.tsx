import { useState } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GROUP_TYPE_LABELS, GroupRecord } from "./types";
import { withErrorMessage } from "@/utils/errorMessage";

/**
 * Search the tenant's groups and pick one or several. `eligible` decides
 * which results can be picked; the others are listed with `reason` so it's
 * clear why they're greyed out. The API still checks every rule (cycles,
 * depth, an existing parent), so this is a convenience, not the guard.
 */
export function GroupPickerDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  multiple = false,
  eligible,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  multiple?: boolean;
  eligible: (
    group: GroupRecord,
  ) => { ok: true } | { ok: false; reason: string };
  onPick: (groupIds: string[]) => Promise<void>;
}) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [results, setResults] = useState<GroupRecord[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setSearch("");
    setResults([]);
    setSelected([]);
    setSearched(false);
  };

  const close = () => {
    reset();
    onOpenChange(false);
  };

  const doSearch = async () => {
    setSearching(true);
    try {
      const { data } = await dataProvider.getList<GroupRecord>("groups", {
        pagination: { page: 1, perPage: 50 },
        sort: { field: "name", order: "ASC" },
        filter: search.trim() ? { q: search.trim() } : {},
      });
      setResults(data);
      setSearched(true);
    } catch (error) {
      notify(withErrorMessage("Error searching for groups", error), {
        type: "error",
      });
    } finally {
      setSearching(false);
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (!multiple) return prev[0] === id ? [] : [id];
      return prev.includes(id)
        ? prev.filter((value) => value !== id)
        : [...prev, id];
    });
  };

  const confirm = async () => {
    if (selected.length === 0) return;
    setSaving(true);
    try {
      await onPick(selected);
      close();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            aria-label="Search by name"
            placeholder="Search by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                doSearch();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            onClick={doSearch}
            disabled={searching}
          >
            Search
          </Button>
        </div>
        <div className="max-h-72 overflow-auto border rounded-md">
          {searching ? (
            <p className="p-4 text-sm text-muted-foreground">Searching…</p>
          ) : results.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {searched ? "No groups found" : "Search for a group"}
            </p>
          ) : (
            <ul className="divide-y">
              {results.map((group) => {
                const check = eligible(group);
                const inputId = `group-pick-${group.id}`;
                return (
                  <li key={group.id} className="flex items-start gap-2 p-2">
                    <Checkbox
                      id={inputId}
                      checked={selected.includes(group.id)}
                      disabled={!check.ok}
                      onCheckedChange={() => toggle(group.id)}
                    />
                    <label
                      htmlFor={inputId}
                      className="flex-1 cursor-pointer [overflow-wrap:anywhere]"
                    >
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {group.name}
                        <Badge variant="secondary">
                          {GROUP_TYPE_LABELS[group.type] ?? group.type}
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {group.id}
                        {check.ok ? "" : ` · ${check.reason}`}
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={confirm}
            disabled={selected.length === 0 || saving}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
