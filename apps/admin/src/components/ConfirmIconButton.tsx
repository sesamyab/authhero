import { useState, type ReactNode } from "react";
import { useNotify, useRefresh } from "ra-core";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/useConfirm";
import { withErrorMessage } from "@/utils/errorMessage";

/**
 * A row's icon button for a remove, unlink or revoke: it asks first, runs
 * the action, says how it went and refreshes the list. Every table row
 * that removes something uses it, so they all ask and report the same way.
 */
export function ConfirmIconButton({
  label,
  icon = <Trash2 className="h-4 w-4" />,
  title,
  content,
  confirmLabel = "Remove",
  disabled,
  onConfirm,
  success,
  errorPrefix,
  onDone,
}: {
  /** The button's accessible name, such as "Remove scope". */
  label: string;
  icon?: ReactNode;
  title: string;
  content?: ReactNode;
  confirmLabel?: string;
  disabled?: boolean;
  onConfirm: () => Promise<unknown>;
  /** The toast after it worked. */
  success: string;
  /** The start of the toast when it failed; the server's message follows. */
  errorPrefix: string;
  /** Runs after it worked; refreshes the page's data by default. */
  onDone?: () => void;
}) {
  const notify = useNotify();
  const refresh = useRefresh();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);

  const handleClick = async () => {
    if (!(await confirm({ title, content, confirmLabel }))) return;
    setBusy(true);
    try {
      await onConfirm();
      notify(success, { type: "success" });
      (onDone ?? refresh)();
    } catch (error) {
      notify(withErrorMessage(errorPrefix, error), { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    // The dialog renders in a portal, but React still bubbles its clicks
    // to the row; stop them so a click in it doesn't open the row.
    <span onClick={(e) => e.stopPropagation()}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={label}
        disabled={disabled || busy}
        onClick={() => void handleClick()}
      >
        {icon}
      </Button>
      {confirmDialog}
    </span>
  );
}
