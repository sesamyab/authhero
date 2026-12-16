import type { ComponentProps, ReactNode } from "react";
import {
  Edit as AdminEdit,
  Show as AdminShow,
  type EditProps,
  type ShowProps,
} from "@/components/admin";
import {
  useEditContext,
  useGetRecordRepresentation,
  useRecordContext,
  useResourceDefinition,
  useShowContext,
} from "ra-core";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingState } from "@/components/states/LoadingState";
import { EditDeleteActions } from "@/components/ConfirmDeleteButton";
import { RecordMeta, type RecordMetaOptions } from "@/components/RecordMeta";

/**
 * The page's shape while its record loads: the vendored Edit and Show
 * render nothing until then, which reads as a blank or broken page.
 */
export function PageLoading() {
  return (
    <div className="my-2 flex flex-col gap-4">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-9 w-full max-w-xl" />
      <LoadingState rows={6} label="Loading page" />
    </div>
  );
}

/**
 * The title row of a record page: the record's name, and its status or type
 * badges right after it. Every record page has this shape, so the badges
 * are never under the title on one page and beside it on another.
 */
export function RecordHeading({
  children,
  badges,
}: {
  children: ReactNode;
  badges?: ReactNode;
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {/* overflow-wrap: anywhere lets a long name or ID wrap. */}
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      {badges ? (
        <span className="flex flex-wrap items-center gap-2 text-sm font-normal tracking-normal">
          {badges}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The record's name as the page title, the same as its breadcrumb: the
 * resource's recordRepresentation (display name, then name, then ID; see
 * recordDisplayName), and the ID when that finds nothing.
 */
function RecordTitle({
  fallback,
  idSource = "id",
  badges,
}: {
  fallback: string;
  idSource?: string;
  badges?: ReactNode;
}) {
  const record = useRecordContext<Record<string, unknown>>();
  const definition = useResourceDefinition();
  const represent = useGetRecordRepresentation(definition.name);
  if (!record) return <>{fallback}</>;
  const represented = represent(record);
  // react-admin falls back to "#<id>" when it finds no name to show.
  const named =
    typeof represented === "string" &&
    (!represented || represented.startsWith("#"))
      ? ""
      : represented;
  const id = record[idSource] ?? record.id;
  return (
    <RecordHeading badges={badges}>
      {named || (id != null ? String(id) : fallback)}
    </RecordHeading>
  );
}

function EditTitle(props: { idSource?: string; badges?: ReactNode }) {
  const { defaultTitle } = useEditContext();
  return <RecordTitle fallback={defaultTitle ?? ""} {...props} />;
}

function ShowTitle(props: { idSource?: string; badges?: ReactNode }) {
  const { defaultTitle } = useShowContext();
  return <RecordTitle fallback={defaultTitle ?? ""} {...props} />;
}

/** The width of a record page: the same column as a form section. */
const PAGE_COLUMN = "max-w-5xl";

/**
 * The vendored `Edit` with a loading placeholder instead of a blank page and
 * the record's name as its title. Saves wait for the server, so a refused
 * save shows its error on the form instead of being undone after the fact,
 * and Delete asks first. Pass `actions` to replace or drop the Delete.
 */
export function Edit({
  meta = {},
  wide = false,
  className,
  children,
  ...props
}: EditProps & {
  /** The ID, status and dates line under the title; `false` hides it. */
  meta?: RecordMetaOptions | false;
  /**
   * Use the full width, for an editor or canvas. Otherwise the header and
   * every tab share the form column, so switching between a form tab and a
   * table tab does not change the page's width.
   */
  wide?: boolean;
}) {
  return (
    <AdminEdit
      loading={<PageLoading />}
      title={
        <EditTitle
          idSource={meta ? meta.idSource : undefined}
          badges={meta ? meta.badges : undefined}
        />
      }
      mutationMode="pessimistic"
      actions={<EditDeleteActions />}
      className={cn(!wide && PAGE_COLUMN, className)}
      {...props}
    >
      <div className={wide ? undefined : PAGE_COLUMN}>
        {meta !== false ? <RecordMeta {...meta} /> : null}
        {children}
      </div>
    </AdminEdit>
  );
}

/**
 * An `Edit` for a per-tenant singleton (settings, branding, MFA, …). It has
 * no list to go back to, so saving stays on the page; its id means nothing
 * to the user, so there is no "Resource > #id" breadcrumb; and it has no
 * DELETE endpoint, so there is no Delete unless `actions` adds one.
 */
export function SingletonEdit(
  props: ComponentProps<typeof Edit> & { title: string },
) {
  return (
    <Edit
      redirect={false}
      disableBreadcrumb
      actions={false}
      meta={false}
      {...props}
    />
  );
}

/** The vendored `Show`, as `Edit` above, with the same title row and meta line. */
export function Show({
  meta = {},
  children,
  ...props
}: ShowProps & { meta?: RecordMetaOptions | false }) {
  return (
    <AdminShow
      loading={<PageLoading />}
      title={
        <ShowTitle
          idSource={meta ? meta.idSource : undefined}
          badges={meta ? meta.badges : undefined}
        />
      }
      {...props}
    >
      {meta !== false ? <RecordMeta {...meta} /> : null}
      {children}
    </AdminShow>
  );
}
