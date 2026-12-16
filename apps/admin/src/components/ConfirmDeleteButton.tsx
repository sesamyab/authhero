import { useState } from "react";
import { Trash } from "lucide-react";
import {
  type RaRecord,
  type RedirectionSideEffect,
  useDelete,
  useGetRecordRepresentation,
  useNotify,
  useRecordContext,
  useRedirect,
  useResourceContext,
} from "ra-core";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/admin/confirm";
import { NoIcon } from "@/components/useConfirm";
import { getErrorMessage } from "@/utils/errorMessage";

/**
 * A button that starts a delete or revoke: outlined in red. The solid red
 * button is kept for the one that confirms it, in the dialog.
 */
export const DESTRUCTIVE_OUTLINE =
  "cursor-pointer hover:bg-destructive/10! text-destructive! border-destructive! focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40";

export interface ConfirmDeleteButtonProps {
  record?: RaRecord;
  resource?: string;
  /** Where to go after a successful delete. Defaults to the resource list. */
  redirect?: RedirectionSideEffect;
  label?: string;
  /** Dialog title; defaults to `Delete <record>?`. */
  title?: string;
  /** Dialog body; defaults to a "cannot be undone" warning. */
  content?: string;
  onDeleted?: () => void;
}

/**
 * The Delete button of an edit page. Unlike the vendored `DeleteButton`,
 * which deletes at once and offers an undo toast, this asks first and then
 * deletes pessimistically, matching the `mutationMode="pessimistic"` the
 * edit pages use for saving.
 */
export function ConfirmDeleteButton(props: ConfirmDeleteButtonProps) {
  const {
    redirect: redirectTo = "list",
    label = "Delete",
    title,
    content = "This cannot be undone.",
    onDeleted,
  } = props;
  const record = useRecordContext(props);
  const resource = useResourceContext(props);
  const [open, setOpen] = useState(false);
  const [deleteOne, { isPending }] = useDelete();
  const notify = useNotify();
  const redirect = useRedirect();
  const getRecordRepresentation = useGetRecordRepresentation(resource);

  if (!record || !resource) return null;

  // The default representation is "#<id>"; a readable field reads better.
  const readable = ["name", "display_name", "email", "username"]
    .map((key) => record[key])
    .find((value): value is string => typeof value === "string" && !!value);
  const representation = getRecordRepresentation(record);
  const name =
    readable ??
    (typeof representation === "string" && representation
      ? representation
      : String(record.id));

  const handleConfirm = () => {
    deleteOne(
      resource,
      { id: record.id, previousData: record },
      {
        mutationMode: "pessimistic",
        onSuccess: () => {
          setOpen(false);
          notify("ra.notification.deleted", {
            type: "info",
            messageArgs: { smart_count: 1, _: "Deleted" },
          });
          onDeleted?.();
          if (redirectTo !== false) {
            redirect(redirectTo, resource);
          }
        },
        onError: (error) => {
          notify(getErrorMessage(error, "Could not delete"), {
            type: "error",
          });
        },
      },
    );
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className={DESTRUCTIVE_OUTLINE}
        onClick={() => setOpen(true)}
        disabled={isPending}
      >
        <Trash />
        {label}
      </Button>
      <Confirm
        isOpen={open}
        loading={isPending}
        title={title ?? `Delete ${name}?`}
        content={content}
        confirm="Delete"
        confirmColor="warning"
        ConfirmIcon={Trash}
        CancelIcon={NoIcon}
        onConfirm={handleConfirm}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** The default actions of an edit page: a confirmed Delete. */
export function EditDeleteActions(props: ConfirmDeleteButtonProps) {
  return (
    <div className="flex justify-end items-center gap-2">
      <ConfirmDeleteButton {...props} />
    </div>
  );
}
