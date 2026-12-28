import { useState, type MouseEvent } from "react";
import { useFieldValue } from "ra-core";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * An identifier in a table cell: monospace so similar IDs are easy to tell
 * apart. It has no copy button, which would get in the way of clicking the row.
 */
export function IdField({
  source = "id",
  className,
}: {
  source?: string;
  className?: string;
}) {
  const value = useFieldValue({ source });
  if (value == null || value === "") {
    return <span className="text-muted-foreground">—</span>;
  }
  return <IdText value={String(value)} className={className} />;
}

/** An identifier in monospace, without a copy button. */
export function IdText({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  return (
    <span className={cn("font-mono text-xs whitespace-nowrap", className)}>
      {value}
    </span>
  );
}

/**
 * An identifier with a copy button that shows on hover or focus. For detail
 * views; in tables with clickable rows use `IdField` or `IdText`.
 */
export function IdValue({
  value,
  maxLength,
  className,
}: {
  value: string;
  /** Shorten a long ID to this many characters; copy still takes all of it. */
  maxLength?: number;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const shortened = maxLength !== undefined && value.length > maxLength;

  const copy = async (event: MouseEvent) => {
    event.stopPropagation();
    await navigator.clipboard?.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <span className={cn("group/id inline-flex items-center gap-1", className)}>
      <span
        className="font-mono text-xs whitespace-nowrap"
        title={shortened ? value : undefined}
      >
        {shortened ? `${value.slice(0, maxLength)}…` : value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 text-muted-foreground opacity-0 group-hover/id:opacity-100 focus-visible:opacity-100"
        aria-label={copied ? "Copied" : `Copy ${value}`}
        title="Copy"
        onClick={copy}
      >
        {copied ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </Button>
    </span>
  );
}
