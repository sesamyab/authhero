import { useState } from "react";
import { useInput, FieldTitle, type InputProps } from "ra-core";
import { X } from "lucide-react";
import {
  FormControl,
  FormError,
  FormField,
  FormLabel,
} from "@/components/admin/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputHelperText } from "@/components/admin/input-helper-text";
import { isHexColor, validateColor } from "./theme-colors";

export type ColorInputProps = InputProps & {
  helperText?: React.ReactNode;
  /**
   * Shown while the field is empty. Used for optional overrides (dark scheme),
   * where empty means "same as light / derived".
   */
  emptyPlaceholder?: string;
  /** Show a button that clears the value back to empty. */
  clearable?: boolean;
  /** Swatch to show while empty (e.g. the light value the field falls back to). */
  fallbackSwatch?: string;
  /**
   * The value the login page uses while the field is empty (a default or a
   * derived colour). Shown in the field as its value, marked with
   * `effectiveLabel`, and the reset button returns the field to it. Editing
   * the shown value stores it as the tenant's own.
   */
  effectiveValue?: string;
  /** Badge for a field showing `effectiveValue`, e.g. "Default". */
  effectiveLabel?: string;
  /** Badge for a field with a value of its own; "Custom" by default. */
  valueLabel?: string;
};

// An empty input is "" rather than ra-core's default null, so clearing a
// value is sent as a clear instead of being dropped from the PATCH.
const keepEmptyString = (v: string | null | undefined) => v ?? "";

export function ColorInput(props: ColorInputProps) {
  const {
    label,
    source,
    helperText,
    emptyPlaceholder,
    clearable,
    fallbackSwatch,
    effectiveValue,
    effectiveLabel,
    valueLabel = "Custom",
  } = props;
  const validate = props.validate
    ? Array.isArray(props.validate)
      ? [...props.validate, validateColor]
      : [props.validate, validateColor]
    : validateColor;
  const { id, field, isRequired } = useInput({
    ...props,
    validate,
    parse: keepEmptyString,
  });

  const storedValue = typeof field.value === "string" ? field.value : "";
  // A field with an effective value shows it while nothing is stored, and a
  // stored value equal to it counts as not overridden.
  const usesEffective =
    !!effectiveValue &&
    (storedValue === "" ||
      storedValue.toLowerCase() === effectiveValue.toLowerCase());
  // While the text is being edited it shows exactly what was typed, so
  // clearing it to type a new colour doesn't snap back to the effective one.
  const [draft, setDraft] = useState<string | null>(null);
  const stringValue = draft ?? (storedValue || effectiveValue || "");
  const swatchValue = isHexColor(stringValue)
    ? stringValue.slice(0, 7)
    : fallbackSwatch && !stringValue && isHexColor(fallbackSwatch)
      ? fallbackSwatch.slice(0, 7)
      : "#000000";
  const isEmpty = effectiveValue ? usesEffective : stringValue === "";
  const showNone =
    !isHexColor(stringValue) &&
    !(isEmpty && fallbackSwatch && isHexColor(fallbackSwatch));
  const invalid = validateColor(stringValue) !== undefined;

  const showReset =
    !!clearable && (effectiveValue ? storedValue !== "" : !isEmpty);
  return (
    <FormField id={id} name={field.name}>
      {label !== false && (
        <FormLabel>
          <FieldTitle label={label} source={source} isRequired={isRequired} />
          {effectiveLabel && (
            <span
              className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
                usesEffective
                  ? "bg-muted text-muted-foreground"
                  : "bg-primary/10 text-foreground"
              }`}
              data-testid="color-source"
            >
              {usesEffective ? effectiveLabel : valueLabel}
            </span>
          )}
        </FormLabel>
      )}
      <FormControl>
        <div className="flex items-center gap-2">
          {/* A round swatch the height of the input. The colour is painted
              on the circle itself and the native picker sits invisibly on
              top, so the browser's grey swatch frame never shows. */}
          <div
            className={`relative size-9 shrink-0 overflow-hidden rounded-full border focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 ${
              showNone
                ? "border-dashed border-muted-foreground bg-[conic-gradient(#e5e5e5_25%,#fff_0_50%,#e5e5e5_0_75%,#fff_0)] bg-[length:8px_8px]"
                : "border-black/10 dark:border-white/15"
            }`}
            data-empty={showNone || undefined}
          >
            {!showNone && (
              <span
                aria-hidden
                className={`absolute inset-0 ${
                  isEmpty && emptyPlaceholder && !effectiveValue
                    ? "opacity-50"
                    : ""
                }`}
                style={{ backgroundColor: swatchValue }}
              />
            )}
            <input
              type="color"
              value={swatchValue}
              onChange={(e) => field.onChange(e.target.value)}
              onBlur={field.onBlur}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              aria-label={typeof label === "string" ? label : source}
            />
          </div>
          {/* The reset sits inside the hex field, like the Bold toggle in
              the text-size fields. A stored value equal to the effective one
              still gets a reset, so the tenant can go back to following the
              default. */}
          <div className="relative min-w-0 flex-1">
            <Input
              type="text"
              value={stringValue}
              onChange={(e) => {
                if (effectiveValue) setDraft(e.target.value);
                field.onChange(e.target.value);
              }}
              onBlur={() => {
                setDraft(null);
                field.onBlur();
              }}
              placeholder={emptyPlaceholder ?? "#000000"}
              aria-invalid={invalid || undefined}
              className={`font-mono ${showReset ? "pr-8" : ""}`}
            />
            {showReset && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="absolute top-1/2 right-1.5 size-6 -translate-y-1/2 rounded-full text-muted-foreground hover:text-foreground"
                onClick={() => field.onChange("")}
                aria-label={`Reset ${typeof label === "string" ? label : source}${effectiveValue ? " to default" : ""}`}
                title={effectiveValue ? "Reset to default" : "Reset"}
              >
                <X className="size-4" />
              </Button>
            )}
          </div>
        </div>
      </FormControl>
      <InputHelperText helperText={helperText} />
      {invalid ? (
        <p role="alert" className="text-sm text-destructive">
          {validateColor(stringValue)}
        </p>
      ) : (
        <FormError />
      )}
    </FormField>
  );
}
