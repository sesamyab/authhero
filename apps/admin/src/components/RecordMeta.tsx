import type { ReactNode } from "react";
import { useRecordContext } from "ra-core";
import { IdValue } from "@/components/IdField";
import { DateTime } from "@/components/DateTime";

export interface RecordMetaOptions {
  /** The record field holding its identifier; `id` by default. */
  idSource?: string;
  /** What the identifier is called; "ID" by default. */
  idLabel?: string;
  /** Status or type badges, shown in the title row after the name. */
  badges?: ReactNode;
  /** Shown first on the line, such as a user's email. */
  subtitle?: ReactNode;
  /** The record field holding when it was created; `created_at` by default. */
  createdSource?: string;
}

/**
 * The line under a detail page's title: the record's ID with a copy button,
 * and when it was created and last updated. Badges go in the title row. Every detail
 * page shows these here, so they are not repeated as read-only inputs.
 */
export function RecordMeta({
  idSource = "id",
  idLabel = "ID",
  subtitle,
  createdSource = "created_at",
}: RecordMetaOptions) {
  const record = useRecordContext<Record<string, unknown>>();
  if (!record) return null;
  const id = record[idSource];
  const created = record[createdSource];
  const updated = record.updated_at;
  if (!id && !created && !updated && !subtitle) return null;
  return (
    <div className="-mt-1 mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {subtitle ? <span>{subtitle}</span> : null}
      {id ? (
        <span className="inline-flex items-center gap-1.5">
          {idLabel}
          <IdValue value={String(id)} className="text-foreground/80" />
        </span>
      ) : null}
      {created ? (
        <span>
          Created <DateTime value={created} />
        </span>
      ) : null}
      {updated && updated !== created ? (
        <span>
          Updated <DateTime value={updated} relative />
        </span>
      ) : null}
    </div>
  );
}
