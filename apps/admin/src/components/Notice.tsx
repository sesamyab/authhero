import type { ReactNode } from "react";
import {
  CircleAlert,
  CircleCheck,
  Info,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type NoticeTone = "info" | "success" | "warning" | "danger" | "neutral";

export const NOTICE_TONES: Record<
  NoticeTone,
  { box: string; icon: string; Icon: LucideIcon }
> = {
  info: {
    box: "border-sky-200 bg-sky-50/70 dark:border-sky-900/60 dark:bg-sky-950/30",
    icon: "text-sky-600 dark:text-sky-400",
    Icon: Info,
  },
  success: {
    box: "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30",
    icon: "text-emerald-600 dark:text-emerald-400",
    Icon: CircleCheck,
  },
  warning: {
    box: "border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/30",
    icon: "text-amber-600 dark:text-amber-400",
    Icon: TriangleAlert,
  },
  danger: {
    box: "border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30",
    icon: "text-red-600 dark:text-red-400",
    Icon: CircleAlert,
  },
  neutral: {
    box: "border-border bg-muted/40",
    icon: "text-muted-foreground",
    Icon: Info,
  },
};

/**
 * An inline message on a page: a soft tinted box, a coloured icon and
 * plain text, in the same four tones as StatusBadge (info, success,
 * warning, danger) plus neutral. The text keeps the normal colours so it
 * reads the same in every tone; only the box and icon carry the colour.
 */
export function Notice({
  tone = "info",
  title,
  children,
  action,
  icon,
  className,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  children?: ReactNode;
  /** A button or link on the right, such as Retry or Customize. */
  action?: ReactNode;
  /** Replaces the tone's own icon; `null` shows none. */
  icon?: ReactNode;
  className?: string;
}) {
  const t = NOTICE_TONES[tone];
  const shownIcon = icon === undefined ? <t.Icon /> : icon;
  return (
    <div
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
      data-tone={tone}
      className={cn(
        "flex items-start gap-3 rounded-lg border px-4 py-3 text-sm",
        t.box,
        className,
      )}
    >
      {shownIcon ? (
        <span
          className={cn("mt-0.5 shrink-0 [&_svg]:size-4", t.icon)}
          aria-hidden
        >
          {shownIcon}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title ? <p className="font-medium text-foreground">{title}</p> : null}
        {children ? (
          <div className="text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2">
            {children}
          </div>
        ) : null}
      </div>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
    </div>
  );
}
