import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/**
 * A small pill switch between views of the same thing (Form / JSON, Fields /
 * HTML). It looks like the segmented tabs (`data-variant="segmented"`), so
 * every view switch in the admin reads the same, and unlike page tabs it
 * doesn't look like a second row of navigation. Always one option is on.
 */
export function ViewSwitch<T extends string>({
  value,
  onChange,
  options,
  className,
  "aria-label": ariaLabel = "View",
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: ReactNode; disabled?: boolean }[];
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      // A click on the option that is already on would clear it: ignore that.
      onValueChange={(v) => {
        if (v) onChange(v as T);
      }}
      aria-label={ariaLabel}
      className={cn("rounded-md bg-muted p-[2px]", className)}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className={cn(
            "h-auto min-w-0 flex-none gap-1 px-2.5 [&_svg]:size-3 py-0.5 text-xs font-medium text-muted-foreground",
            // Written out in full so Tailwind finds the classes.
            "rounded-[calc(var(--radius-md)-2px)] first:rounded-[calc(var(--radius-md)-2px)] last:rounded-[calc(var(--radius-md)-2px)]",
            "hover:bg-transparent hover:text-foreground",
            "data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs",
            // A thin ring for keyboard focus, not the form fields' heavy one.
            "focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring/40",
          )}
        >
          {option.icon}
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
