import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Settings-style form layout. Long forms are split into titled sections, each
 * on its own card, and kept to a readable width; fields that belong together
 * sit side by side on wide screens with `FieldPair`.
 *
 *   <FormSections>
 *     <FormSection title="Support" description="Shown on the login pages.">
 *       <FieldPair>
 *         <TextInput source="support_email" />
 *         <TextInput source="support_url" />
 *       </FieldPair>
 *     </FormSection>
 *   </FormSections>
 */
export function FormSections({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex max-w-5xl flex-col gap-4", className)}>
      {children}
    </div>
  );
}

export interface FormSectionProps {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Render the section folded away behind its heading, e.g. legacy flags. */
  collapsible?: boolean;
  /** For a collapsible section: whether it starts open. */
  defaultOpen?: boolean;
  className?: string;
}

function SectionHeading({
  title,
  description,
}: Pick<FormSectionProps, "title" | "description">) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-base font-semibold">{title}</h3>
      {description ? (
        <p className="text-sm text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

export function FormSection({
  title,
  description,
  children,
  collapsible,
  defaultOpen = false,
  className,
}: FormSectionProps) {
  const sectionClass = cn(
    "rounded-xl border bg-card p-6 text-card-foreground shadow-xs",
    className,
  );
  // A button placed straight in a section keeps its own width.
  const body = (
    <div className="mt-4 flex flex-col gap-4 [&>button]:self-start">
      {children}
    </div>
  );

  if (collapsible) {
    return (
      <details className={cn("group", sectionClass)} open={defaultOpen}>
        <summary className="flex cursor-pointer list-none items-start gap-2 rounded-md [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
            aria-hidden
          />
          <SectionHeading title={title} description={description} />
        </summary>
        {body}
      </details>
    );
  }

  return (
    <section className={sectionClass}>
      <SectionHeading title={title} description={description} />
      {body}
    </section>
  );
}

/** Two related fields side by side from medium screens up. */
export function FieldPair({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid items-start gap-4 md:grid-cols-2 [&>*]:min-w-0",
        className,
      )}
    >
      {children}
    </div>
  );
}
