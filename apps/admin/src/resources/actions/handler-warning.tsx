import { useMemo } from "react";
import { useRecordContext } from "ra-core";
import { useFormContext, useWatch } from "react-hook-form";
import { Notice } from "@/components/Notice";
import { Button } from "@/components/ui/button";
import { isSyncedRowId, rowIdOf } from "@/lib/syncedRows";
import { getDefaultCodeTemplate, getTriggerName } from "../hooks/hookConstants";
import { ACTION_TRIGGER_IDS } from "./formMapping";
import { findHandlerMismatch } from "./handlerCheck";

const STARTER_CODE = new Set(ACTION_TRIGGER_IDS.map(getDefaultCodeTemplate));

/**
 * Warns when the selected trigger would never run the code. It is advice, not
 * validation: it blocks nothing.
 */
export function HandlerWarning({
  ignoreStarterCode = false,
}: {
  /** On create, untouched starter code is replaced when the trigger changes. */
  ignoreStarterCode?: boolean;
}) {
  const code: unknown = useWatch({ name: "code" });
  const triggerId: unknown = useWatch({ name: "trigger_id" });
  const inherit: unknown = useWatch({ name: "inherit" });
  const record = useRecordContext();
  const { setValue } = useFormContext();

  const mismatch = useMemo(
    () =>
      typeof code === "string" && typeof triggerId === "string"
        ? findHandlerMismatch(code, triggerId)
        : null,
    [code, triggerId],
  );

  if (!mismatch || typeof triggerId !== "string") return null;
  if (inherit || isSyncedRowId(rowIdOf(record))) return null;
  if (ignoreStarterCode && STARTER_CODE.has(String(code))) return null;

  const { expected, otherTriggers, unsupportedSyntax } = mismatch;

  return (
    <Notice tone="warning" title={`This code does not export ${expected}`}>
      <p>
        The &quot;{getTriggerName(triggerId)}&quot; trigger runs{" "}
        <code>exports.{expected}</code>, so this code will not run on it.
      </p>
      {unsupportedSyntax && (
        <p>
          Actions have no <code>module.exports</code> or <code>export</code>;
          write <code>exports.{expected} = …</code> instead.
        </p>
      )}
      {otherTriggers.map((other) => (
        <div key={other.triggerId} className="mt-2 flex flex-col gap-1">
          <p>
            The code exports <code>{other.handler}</code>, which the &quot;
            {getTriggerName(other.triggerId)}&quot; trigger runs.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() =>
              setValue("trigger_id", other.triggerId, { shouldDirty: true })
            }
          >
            Switch trigger to {getTriggerName(other.triggerId)}
          </Button>
        </div>
      ))}
    </Notice>
  );
}
