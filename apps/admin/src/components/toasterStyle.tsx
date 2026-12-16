import { cn } from "@/lib/utils";
import { NOTICE_TONES, type NoticeTone } from "@/components/Notice";
import type { ToasterProps } from "sonner";

/** A toast type's icon, in the colour of the matching Notice tone. */
function toneIcon(tone: NoticeTone) {
  const { Icon, icon } = NOTICE_TONES[tone];
  return <Icon className={cn("size-4", icon)} />;
}

/**
 * The admin's toast look: a plain card, like a popover, with the type shown
 * only by a coloured icon (the same colours as Notice and StatusBadge),
 * rather than a fully coloured toast per type. Bottom right, so it doesn't
 * cover the middle of a form.
 */
export const TOASTER_PROPS: ToasterProps = {
  richColors: false,
  position: "bottom-right",
  closeButton: true,
  icons: {
    success: toneIcon("success"),
    info: toneIcon("info"),
    warning: toneIcon("warning"),
    error: toneIcon("danger"),
  },
  toastOptions: {
    classNames: {
      toast:
        "!items-start !gap-3 !rounded-lg !border-border !bg-popover !text-popover-foreground !shadow-lg",
      icon: "!mt-0.5",
      title: "!font-normal !leading-snug",
      actionButton: "!bg-primary !text-primary-foreground",
    },
  },
};
