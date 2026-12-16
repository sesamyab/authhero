import {
  SimpleForm as AdminSimpleForm,
  type SimpleFormProps,
} from "@/components/admin/simple-form";
import { cn } from "@/lib/utils";

/**
 * The vendored `SimpleForm` at full width. Its `max-w-lg` suits a bare
 * column of inputs, but every form here lays its fields out in section cards
 * or tabs that set their own width.
 */
export function SimpleForm({ className, ...props }: SimpleFormProps) {
  return <AdminSimpleForm className={cn("max-w-none", className)} {...props} />;
}
