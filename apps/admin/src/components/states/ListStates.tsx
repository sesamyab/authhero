import type { ComponentType, ReactNode } from "react";
import {
  useGetResourceLabel,
  useListContext,
  useResourceContext,
  useResourceDefinition,
} from "ra-core";
import { CreateButton } from "@/components/admin/create-button";
import { EmptyState } from "@/components/states/EmptyState";
import { ErrorState } from "@/components/states/ErrorState";

/** What a list shows when the resource has no records and no filter is set. */
export interface ListEmptyOptions {
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title?: ReactNode;
  description?: ReactNode;
  /** Replaces the default Create button. */
  action?: ReactNode;
}

function useListTitle(title: ReactNode | string | false | undefined) {
  const resource = useResourceContext();
  const getResourceLabel = useGetResourceLabel();
  if (title === false) return null;
  if (title !== undefined) return title;
  return resource ? getResourceLabel(resource, 2) : null;
}

function ListHeading({ title }: { title: ReactNode }) {
  if (!title) return null;
  return <h2 className="my-2 text-2xl font-bold tracking-tight">{title}</h2>;
}

export function ListEmpty({
  listTitle,
  icon,
  title,
  description,
  action,
  views,
  header,
}: ListEmptyOptions & {
  listTitle?: ReactNode | string | false;
  /** The list's view tabs, kept so an empty view can be switched away from. */
  views?: ReactNode;
  /** The list's own header, so an empty list keeps its title row. */
  header?: ReactNode;
}) {
  const resource = useResourceContext();
  const { hasCreate } = useResourceDefinition({ resource });
  const heading = useListTitle(listTitle);
  const getResourceLabel = useGetResourceLabel();
  const plural = resource ? getResourceLabel(resource, 2) : "records";

  return (
    <>
      {header ?? <ListHeading title={heading} />}
      {views ? <div className="mt-2 mb-1">{views}</div> : null}
      <EmptyState
        className="mt-4"
        icon={icon}
        title={title ?? `No ${plural.toLowerCase()} yet`}
        description={description}
        action={action ?? (hasCreate ? <CreateButton /> : null)}
      />
    </>
  );
}

export function ListError({
  listTitle,
  header,
}: {
  listTitle?: ReactNode | string | false;
  header?: ReactNode;
}) {
  const { error, refetch, isFetching } = useListContext();
  const heading = useListTitle(listTitle);
  return (
    <>
      {header ?? <ListHeading title={heading} />}
      <ErrorState
        title="Could not load the list"
        error={error}
        onRetry={() => refetch()}
        retrying={isFetching}
      />
    </>
  );
}
