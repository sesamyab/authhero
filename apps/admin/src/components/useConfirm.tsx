import { type ReactNode, useCallback, useRef, useState } from "react";
import { Confirm } from "@/components/admin/confirm";

/**
 * The vendored dialog always draws an icon on both buttons; a "!" on Cancel
 * reads as a warning on the safe choice. Passed to drop them.
 */
export const NoIcon = () => null;

export interface ConfirmOptions {
  title: string;
  content?: ReactNode;
  /** Label of the confirm button. Defaults to "Confirm". */
  confirmLabel?: string;
  /** Destructive actions get a red confirm button. Defaults to true. */
  destructive?: boolean;
}

/**
 * Ask before a one-click destructive action:
 *
 *   const { confirm, confirmDialog } = useConfirm();
 *   const onRemove = async () => {
 *     if (!(await confirm({ title: "Remove role?" }))) return;
 *     ...
 *   };
 *   return <>{...}{confirmDialog}</>;
 *
 * Wraps the vendored `Confirm` dialog so pages don't each keep their own
 * open/pending state.
 */
export function useConfirm() {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const settle = useCallback((ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOptions(null);
  }, []);

  const confirm = useCallback((next: ConfirmOptions) => {
    // A second ask while one is open cancels the first.
    resolver.current?.(false);
    setOptions(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const confirmDialog = (
    <Confirm
      isOpen={options !== null}
      title={options?.title ?? ""}
      content={options?.content}
      confirm={options?.confirmLabel ?? "Confirm"}
      confirmColor={options?.destructive === false ? "primary" : "warning"}
      ConfirmIcon={NoIcon}
      CancelIcon={NoIcon}
      onConfirm={() => settle(true)}
      onClose={() => settle(false)}
    />
  );

  return { confirm, confirmDialog };
}
