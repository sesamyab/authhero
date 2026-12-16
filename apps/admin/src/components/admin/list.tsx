import { Breadcrumb, BreadcrumbPage } from "@/components/admin/breadcrumb";
import type { ListBaseProps, ListControllerResult, RaRecord } from "ra-core";
import {
  FilterContext,
  FilterLiveForm,
  ListBase,
  useGetResourceLabel,
  useResourceContext,
  useResourceDefinition,
  useTranslate,
} from "ra-core";
import type { FormHTMLAttributes, ReactElement, ReactNode } from "react";
import { isValidElement } from "react";
import { cn } from "@/lib/utils";
import { ColumnsButton } from "@/components/admin/columns-button";
import { CreateButton } from "@/components/admin/create-button";
import { ListPagination } from "@/components/admin/list-pagination";
import { FilterButton, FilterForm } from "@/components/admin/filter-form";
import { SearchInput } from "@/components/admin/search-input";
import {
  ListEmpty,
  ListError,
  type ListEmptyOptions,
} from "@/components/states/ListStates";
import { ExportMenu } from "@/components/ExportMenu";
import { PageHeader } from "@/components/PageHeader";

/**
 * A complete list page with breadcrumb, title, filters, and pagination.
 *
 * It fetches a list of records from the data provider (via ra-core hooks),
 * puts them in a ListContext, renders a default layout (breadcrumb, title,
 * action buttons, inline filters, pagination), then renders its children
 * (usually a <DataTable>).
 *
 * @see {@link https://marmelab.com/shadcn-admin-kit/docs/list/ List documentation}
 *
 * @example
 * import { DataTable, List } from "@/components/admin";
 *
 * export const UserList = () => (
 *   <List>
 *     <DataTable>
 *       <DataTable.Col source="id" />
 *       <DataTable.Col source="name" />
 *       <DataTable.Col source="username" />
 *       <DataTable.Col source="email" />
 *       <DataTable.Col source="address.street" />
 *       <DataTable.Col source="phone" />
 *       <DataTable.Col source="website" />
 *       <DataTable.Col source="company.name" />
 *     </DataTable>
 *   </List>
 * );
 */
export const List = <RecordType extends RaRecord = RaRecord>(
  props: ListProps<RecordType>,
) => {
  const {
    debounce,
    disableAuthentication,
    disableSyncWithLocation,
    exporter,
    filter,
    filterDefaultValues,
    loading,
    perPage,
    queryOptions,
    resource,
    sort,
    storeKey,
    emptyState = {},
    description = emptyState ? emptyState.description : undefined,
    ...rest
  } = props;
  const header = (
    <ListStateHeader
      title={rest.title}
      description={description}
      actions={rest.actions}
    />
  );

  return (
    <ListBase<RecordType>
      debounce={debounce}
      disableAuthentication={disableAuthentication}
      disableSyncWithLocation={disableSyncWithLocation}
      exporter={exporter}
      filter={filter}
      filterDefaultValues={filterDefaultValues}
      loading={loading}
      perPage={perPage}
      queryOptions={queryOptions}
      resource={resource}
      sort={sort}
      storeKey={storeKey}
      // An empty resource explains itself and offers Create; a failed load
      // says so with a retry instead of looking like an empty table.
      empty={
        emptyState === false ? undefined : (
          <ListEmpty
            listTitle={rest.title}
            views={rest.views}
            header={header}
            {...emptyState}
            // The header says what the list holds; the empty card need not
            // say it again.
            description={
              emptyState.description === description
                ? undefined
                : emptyState.description
            }
          />
        )
      }
      error={<ListError listTitle={rest.title} header={header} />}
    >
      <ListView<RecordType> description={description} {...rest} />
    </ListBase>
  );
};

export interface ListProps<RecordType extends RaRecord = RaRecord>
  extends ListBaseProps<RecordType>, ListViewProps<RecordType> {
  /**
   * What to show when the resource has no records and no filter is set.
   * `false` keeps the table with its own empty state.
   */
  emptyState?: ListEmptyOptions | false;
}

/**
 * The view component for List pages with layout and UI.
 *
 * @internal
 */
export const ListView = <RecordType extends RaRecord = RaRecord>(
  props: ListViewProps<RecordType>,
) => {
  const {
    disableBreadcrumb,
    disableSearch,
    disableColumns,
    filters,
    pagination = defaultPagination,
    searchPlaceholder,
    searchSource = "q",
    title,
    description,
    views,
    children,
    actions,
  } = props;
  const translate = useTranslate();
  const resource = useResourceContext();
  if (!resource) {
    throw new Error(
      "The ListView component must be used within a ResourceContextProvider",
    );
  }
  const getResourceLabel = useGetResourceLabel();
  const resourceLabel = getResourceLabel(resource, 2);
  const finalTitle =
    title !== undefined
      ? title
      : translate("ra.page.list", {
          name: resourceLabel,
        });
  const listActions = actions ?? <DefaultListActions />;

  return (
    <>
      {!disableBreadcrumb && (
        <Breadcrumb>
          <BreadcrumbPage>{resourceLabel}</BreadcrumbPage>
        </Breadcrumb>
      )}

      <FilterContext.Provider value={filters}>
        {/* Without a title (a list inside tabs) the actions join the
            toolbar instead of sitting alone on a row of their own. */}
        {finalTitle !== false ? (
          <PageHeader
            title={finalTitle}
            description={description}
            actions={listActions}
          />
        ) : null}
        {views ? <div className="mt-2 mb-1">{views}</div> : null}
        <ListToolbar
          disableSearch={disableSearch}
          disableColumns={disableColumns}
          filters={filters}
          searchPlaceholder={searchPlaceholder}
          searchSource={searchSource}
          actions={finalTitle === false ? listActions : undefined}
        />
        <FilterForm searchSource={disableSearch ? undefined : searchSource} />

        <div className={cn("my-2", props.className)}>{children}</div>
        {pagination}
      </FilterContext.Provider>
    </>
  );
};

const defaultPagination = <ListPagination />;

/** Create (when the resource has one) and Export: a list's default actions. */
function DefaultListActions() {
  const resource = useResourceContext();
  const { hasCreate } = useResourceDefinition({ resource });
  return (
    <div className="flex items-center gap-2">
      {hasCreate ? <CreateButton /> : null}
      <ExportMenu />
    </div>
  );
}

/**
 * The title row an empty or failed list keeps, the same as the full list's:
 * title, description and actions.
 */
function ListStateHeader({
  title,
  description,
  actions,
}: {
  title?: ReactNode | string | false;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  const resource = useResourceContext();
  const getResourceLabel = useGetResourceLabel();
  if (title === false) return null;
  const heading =
    title !== undefined ? title : resource ? getResourceLabel(resource, 2) : "";
  return (
    <PageHeader
      title={heading}
      description={description}
      actions={actions ?? <DefaultListActions />}
    />
  );
}

const ListToolbar = ({
  disableSearch,
  disableColumns,
  filters,
  searchPlaceholder,
  searchSource = "q",
  actions,
}: {
  disableSearch?: boolean;
  disableColumns?: boolean;
  filters?: ReactNode[];
  searchPlaceholder?: string;
  searchSource?: string;
  actions?: ReactNode;
}) => {
  const togglableFilters = (filters ?? []).filter(
    (filter) =>
      isValidElement(filter) &&
      !(filter.props as { alwaysOn?: boolean }).alwaysOn &&
      (filter.props as { source?: string }).source !== searchSource,
  );
  const hasToggleableFilters = togglableFilters.length > 0;

  if (disableSearch && !hasToggleableFilters && disableColumns && !actions) {
    return null;
  }

  return (
    <div className="flex items-center gap-2 my-2">
      {/* Query controls (search + filters) on the left */}
      {!disableSearch && (
        <div className="flex w-full max-w-sm">
          <FilterLiveForm formComponent={SearchFormComponent}>
            <SearchInput
              source={searchSource}
              placeholder={searchPlaceholder}
              className="flex-grow"
            />
          </FilterLiveForm>
        </div>
      )}
      {/* No disabled placeholder: a page without filters shows no button. */}
      {hasToggleableFilters ? <FilterButton /> : null}
      {/* Actions and display controls (columns) on the right */}
      {actions || !disableColumns ? (
        <div className="ml-auto flex items-center gap-2">
          {actions}
          {!disableColumns ? <ColumnsButton /> : null}
        </div>
      ) : null}
    </div>
  );
};

const SearchFormComponent = (props: FormHTMLAttributes<HTMLFormElement>) => (
  <form {...props} className="flex w-full" />
);

export const Empty = () => {
  const translate = useTranslate();
  const resource = useResourceContext();
  const getResourceLabel = useGetResourceLabel();
  const { hasCreate } = useResourceDefinition({ resource });
  if (!resource) {
    return null;
  }
  const resourceName = translate(`resources.${resource}.forcedCaseName`, {
    smart_count: 0,
    _: resource ? getResourceLabel(resource, 0) : undefined,
  });
  const emptyMessage = translate("ra.page.empty", { name: resourceName });
  const inviteMessage = translate("ra.page.invite");

  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2 text-center">
      <h2 className="text-2xl font-semibold">
        {translate(`resources.${resource}.empty`, {
          _: emptyMessage,
        })}
      </h2>
      {hasCreate ? (
        <>
          <p className="text-muted-foreground">
            {translate(`resources.${resource}.invite`, {
              _: inviteMessage,
            })}
          </p>
          <CreateButton />
        </>
      ) : null}
    </div>
  );
};

export interface ListViewProps<RecordType extends RaRecord = RaRecord> {
  children?: ReactNode;
  disableBreadcrumb?: boolean;
  disableSearch?: boolean;
  disableColumns?: boolean;
  render?: (props: ListControllerResult<RecordType, Error>) => ReactNode;
  actions?: ReactElement | false;
  filters?: ReactNode[];
  pagination?: ReactNode;
  searchPlaceholder?: string;
  searchSource?: string;
  title?: ReactNode | string | false;
  /** A line under the title saying what the list holds. */
  description?: ReactNode;
  /**
   * Tabs that switch what the list shows (e.g. JWT / SAML keys), between
   * the header and the search row.
   */
  views?: ReactNode;
  className?: string;
}
