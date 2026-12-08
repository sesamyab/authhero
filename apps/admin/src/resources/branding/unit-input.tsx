import { useId } from "react";
import { useController } from "react-hook-form";
import { Bold } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Toggle } from "@/components/ui/toggle";
import { cn } from "@/lib/utils";

// Hides the number spinners so they don't collide with the unit.
const noSpinners =
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

/**
 * A number field with its CSS unit inside the input and, with `boldSource`,
 * a Bold toggle at its right end (a text style is then one compact field).
 */
export function UnitInput({
  source,
  boldSource,
  label,
  unit,
  className,
}: {
  source: string;
  boldSource?: string;
  label: string;
  unit: "px" | "%" | "°";
  className?: string;
}) {
  const id = useId();
  const { field } = useController({ name: source });
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          name={field.name}
          ref={field.ref}
          onBlur={field.onBlur}
          value={field.value ?? ""}
          onChange={(e) =>
            field.onChange(
              e.target.value === "" ? null : Number(e.target.value),
            )
          }
          className={cn(noSpinners, boldSource ? "pr-20" : "pr-10")}
        />
        <div className="absolute inset-y-0 right-1 flex items-center gap-1">
          <span className="pr-2 text-sm text-muted-foreground">{unit}</span>
          {boldSource && <BoldToggle source={boldSource} label={label} />}
        </div>
      </div>
    </div>
  );
}

function BoldToggle({ source, label }: { source: string; label: string }) {
  const { field } = useController({ name: source });
  return (
    <Toggle
      size="sm"
      pressed={!!field.value}
      onPressedChange={field.onChange}
      aria-label={`${label} bold`}
      title="Bold"
      className="h-7 w-7 min-w-7 px-0 data-[state=on]:bg-foreground data-[state=on]:text-background"
    >
      <Bold />
    </Toggle>
  );
}
