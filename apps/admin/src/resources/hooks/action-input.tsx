import { useState } from "react";
import { required, useCreatePath, useGetList } from "ra-core";
import { Link } from "react-router-dom";
import { useWatch } from "react-hook-form";
import { SelectInput } from "@/components/admin";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/Notice";
import { getTriggerName } from "./hookConstants";
import {
  actionSupportsTrigger,
  type ActionRecord,
} from "../action-triggers/bindings";

/** Select compatible Actions by name, retaining older hook-code references. */
export function ActionInput() {
  const triggerId = useWatch({ name: "trigger_id" }) as string | undefined;
  const selected = useWatch({ name: "code_id" }) as string | undefined;
  const [perPage, setPerPage] = useState(200);
  const createPath = useCreatePath();
  const { data, total, isPending, error } = useGetList<ActionRecord>(
    "actions",
    {
      pagination: { page: 1, perPage },
      sort: { field: "name", order: "ASC" },
    },
  );
  const choices = (data ?? [])
    .filter((action) => actionSupportsTrigger(action, triggerId))
    .map((action) => ({ id: action.id, name: action.name }));
  const noneSupports =
    !!triggerId && !!data?.length && choices.length === 0 && !selected;
  if (selected && !choices.some((choice) => choice.id === selected)) {
    choices.push({
      id: selected,
      name:
        data?.find((action) => action.id === selected)?.name ??
        `Action ${selected} (current)`,
    });
  }
  const hasMore = (total ?? 0) > (data?.length ?? 0);
  const actionsPath = createPath({ resource: "actions", type: "list" });
  return (
    <>
      {noneSupports && (
        <Notice
          tone="warning"
          title={`No ${hasMore ? "loaded " : ""}action supports ${getTriggerName(triggerId)}`}
        >
          An action&apos;s trigger decides which hooks can use it. Set the
          trigger of an <Link to={actionsPath}>action</Link> to{" "}
          {getTriggerName(triggerId)}, or create a new one.
        </Notice>
      )}
      <SelectInput
        // Hidden rather than removed, so that the field stays required.
        className={noneSupports ? "hidden" : undefined}
        source="code_id"
        label="Action"
        choices={choices}
        isPending={isPending}
        validate={required()}
        helperText={
          error
            ? "Unable to load the Actions library."
            : "Choose an Action that supports this trigger."
        }
      />
      {hasMore && (
        <Button
          type="button"
          variant="outline"
          onClick={() => setPerPage((count) => count + 200)}
        >
          Load more actions
        </Button>
      )}
    </>
  );
}
