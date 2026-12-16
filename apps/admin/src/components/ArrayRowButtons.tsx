import { Plus, Trash2 } from "lucide-react";
import { useSimpleFormIterator, useSimpleFormIteratorItem } from "ra-core";
import { Button } from "@/components/ui/button";

/**
 * Buttons for a SimpleFormIterator of rows (secrets, dependencies, scopes).
 * The vendored ones are bare icons; these say what they add, and remove sits
 * at the end of its row as a quiet icon button with an accessible name.
 *
 *   <SimpleFormIterator inline disableClear disableReordering
 *     addButton={<AddRowButton label="Add secret" />}
 *     removeButton={<RemoveRowButton label="Remove secret" />}>
 */
export function AddRowButton({ label }: { label: string }) {
  const { add } = useSimpleFormIterator();
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => add()}>
      <Plus className="size-4" aria-hidden />
      {label}
    </Button>
  );
}

export function RemoveRowButton({ label = "Remove" }: { label?: string }) {
  const { remove, index } = useSimpleFormIteratorItem();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={() => remove()}
      aria-label={`${label} ${index + 1}`}
      title={label}
      className="text-muted-foreground hover:text-destructive"
    >
      <Trash2 className="size-4" aria-hidden />
    </Button>
  );
}
