import { useFieldValue } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { StatusBadge, statusTone } from "@/components/StatusBadge";

/**
 * A status, type or strategy as a badge, so short enumerated values read the
 * same in every list. Shows "—" when the record has none.
 */
export function BadgeField({
  source,
  labels,
  status = false,
}: {
  source: string;
  /** Display names for known values; others are shown as they are. */
  labels?: Record<string, string>;
  /** Colour the badge by what the value means (active, failed, …). */
  status?: boolean;
}) {
  const value = useFieldValue({ source });
  if (value === undefined || value === null || value === "") return <>—</>;
  const text = String(value);
  const label = labels?.[text] ?? text;
  if (status) {
    return <StatusBadge tone={statusTone(text)}>{label}</StatusBadge>;
  }
  return <Badge variant="secondary">{label}</Badge>;
}
