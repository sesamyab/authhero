import { SelectInput as AdminSelectInput } from "@/components/admin";
import { cn } from "@/lib/utils";

type Props = React.ComponentProps<typeof AdminSelectInput>;

/**
 * The admin `SelectInput` without its clear (×) button. Branding enums are
 * never cleared on save (`transform.ts` leaves an emptied enum out of the
 * PATCH), so the button only blanked the field; groups reset as a whole.
 */
export function SelectInput({ className, ...props }: Props) {
  return (
    <AdminSelectInput
      {...props}
      className={cn(
        "[&_[data-slot=select-trigger]>[role=button]]:hidden",
        className,
      )}
    />
  );
}
