import { useState } from "react";
import { get, useFormState, useWatch } from "react-hook-form";
import { useSourceContext } from "ra-core";
import { TextInput, type TextInputProps } from "@/components/admin";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Check, Copy, Eye, EyeOff } from "lucide-react";

export type SecretInputProps = TextInputProps & {
  /**
   * Source of the masked preview of the stored secret. Defaults to
   * `<source>_hint`, which is what the management API returns.
   */
  hintSource?: string;
};

/**
 * What the management API returns in place of a stored secret it has no hint
 * for, such as a tenant's Twilio auth token. Sending it back keeps the secret.
 */
export const STORED_SECRET_MASK = "********";

/** True when a value starts or ends with a space, tab or line break. */
export function hasEdgeWhitespace(value: unknown): boolean {
  return typeof value === "string" && value !== value.trim();
}

/**
 * Password-style input for a secret, with show and copy buttons.
 *
 * Most secrets are write-only, so the field starts empty. When the API returns a masked hint (e.g. `3a9f••••••••`) we show it as the placeholder,
 * so you can tell a secret is set — and which one — without revealing it.
 * Submitting the form with the field left blank keeps the stored value.
 *
 * Some secrets come back as a fixed mask under their own name instead. That is
 * treated as a hint too: the field looks empty, and the mask can't be shown,
 * copied or edited as if it were the secret.
 *
 * The masked input hides whitespace, so a secret pasted with a stray
 * leading or trailing space looks fine. We warn when the value starts or
 * ends with whitespace.
 */
export function SecretInput({
  hintSource,
  format,
  ...props
}: SecretInputProps) {
  const [visible, setVisible] = useState(false);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  // Resolve the source against any enclosing scope (e.g. an ArrayInput row),
  // the same way the TextInput itself does.
  const sourceContext = useSourceContext();
  const name = sourceContext.getSource(props.source);
  const returnedHint = useWatch({
    name: hintSource ? sourceContext.getSource(hintSource) : `${name}_hint`,
  });
  // The loaded value, so the hint is still there after typing and clearing.
  const { defaultValues } = useFormState();
  const hint =
    get(defaultValues, name) === STORED_SECRET_MASK
      ? STORED_SECRET_MASK
      : returnedHint;
  const value = useWatch({ name });
  const hasHint = typeof hint === "string" && hint.length > 0;
  const secret =
    typeof value === "string" && value !== STORED_SECRET_MASK ? value : "";
  const copied = secret !== "" && copiedValue === secret;

  const copy = async () => {
    await navigator.clipboard?.writeText(secret);
    setCopiedValue(secret);
  };

  return (
    <div>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextInput
            {...props}
            format={(stored: unknown) => {
              const shown = stored === STORED_SECRET_MASK ? "" : stored;
              return format ? format(shown) : (shown ?? "");
            }}
            type={visible ? "text" : "password"}
            placeholder={hasHint ? hint : props.placeholder}
            helperText={
              props.helperText ??
              (hasHint ? "Leave blank to keep the current value" : undefined)
            }
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide secret" : "Show secret"}
        >
          {visible ? (
            <EyeOff className="h-4 w-4" />
          ) : (
            <Eye className="h-4 w-4" />
          )}
        </Button>
        {secret !== "" && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={copy}
            aria-label={copied ? "Secret copied" : "Copy secret"}
          >
            {copied ? (
              <Check className="h-4 w-4" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </Button>
        )}
      </div>
      {hasEdgeWhitespace(value) && (
        <p
          role="status"
          className="mt-1 flex items-center gap-1 text-sm text-amber-700 dark:text-amber-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          This value starts or ends with whitespace. Check that it was pasted
          correctly.
        </p>
      )}
    </div>
  );
}
