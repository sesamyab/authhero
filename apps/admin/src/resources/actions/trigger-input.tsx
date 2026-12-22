import { SelectInput } from "@/components/admin";
import { ACTION_TRIGGER_CHOICES } from "./formMapping";

/**
 * The description belongs to the open list; the closed select shows only the
 * trigger's name.
 */
function renderChoice(choice: (typeof ACTION_TRIGGER_CHOICES)[number]) {
  return (
    <span className="flex flex-col items-start text-left">
      <span>{choice.name}</span>
      <span className="max-w-md text-xs whitespace-normal text-muted-foreground [[data-slot=select-value]_&]:hidden">
        {choice.description}
      </span>
    </span>
  );
}

export function TriggerInput({ defaultValue }: { defaultValue?: string }) {
  return (
    <SelectInput
      source="trigger_id"
      label="Trigger"
      choices={ACTION_TRIGGER_CHOICES}
      optionText={renderChoice}
      translateChoice={false}
      defaultValue={defaultValue}
      helperText="Choose the event this action supports, then attach it on the Triggers page. Custom Token Exchange actions are selected in a token exchange profile."
    />
  );
}
