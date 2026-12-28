import {
  ListParams,
  escapeLuceneValue,
  splitLuceneOrGroups,
} from "@authhero/adapter-interfaces";

/**
 * Options for fetching all resources with pagination.
 */
export interface FetchAllOptions {
  /**
   * The field to use for cursor-based pagination.
   * It must be unique in the list and one the list can sort and filter by
   * (e.g. 'id', 'client_id'). Not a timestamp: rows that share one would be
   * skipped at a page boundary.
   * @default 'id'
   */
  cursorField?: string;

  /**
   * The sort order for the cursor field.
   * @default 'asc'
   */
  sortOrder?: "asc" | "desc";

  /**
   * Maximum number of items to fetch per page. A page with fewer items is taken
   * as the last one, so keep this within what the list returns at most.
   * @default 100
   */
  pageSize?: number;

  /**
   * Maximum total items to fetch (for safety). When there are more, `fetchAll`
   * throws, see `allowTruncated`. Set to -1 for unlimited.
   * @default 10000
   */
  maxItems?: number;

  /**
   * Return the first `maxItems` items, with a warning, instead of throwing when
   * there are more. Only for callers that can work with a part of the list,
   * such as a picker. Never set it where a missing item means "gone": a sync
   * or a cleanup would remove rows that still exist.
   * @default false
   */
  allowTruncated?: boolean;

  /**
   * Optional filter query (Lucene-style). A query with `OR` works only while
   * the result fits in one page.
   */
  q?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Fetches all resources from a paginated list endpoint by iterating through pages.
 *
 * Uses cursor-based pagination by filtering on a sortable field (like 'id') to ensure
 * consistent results even if data changes between requests.
 *
 * The result is complete or the call throws, so a caller may treat a missing
 * item as one that does not exist. Paging relies on the list to sort by
 * `cursorField` and to apply `>` on it. A list that does not would leave items
 * out without any sign of it, so before a second page is read the list has to
 * show that it does both (see `honorsCursor`). Lists that fit in one page need
 * neither and cost no extra request.
 *
 * `listFn` must return full pages: a wrapper that drops items from a page, or
 * joins the pages of two lists, cannot be read this way.
 *
 * @param listFn - The list function from the adapter (e.g., adapters.tenants.list)
 * @param itemsKey - The key in the response that contains the array of items (e.g., 'tenants', 'users')
 * @param options - Pagination options
 * @returns Promise resolving to an array of all items
 * @throws When the list cannot be read completely, or has more than `maxItems`
 * items and `allowTruncated` is not set
 *
 * @example
 * ```typescript
 * // Fetch all tenants
 * const allTenants = await fetchAll(
 *   (params) => adapters.tenants.list(params),
 *   'tenants'
 * );
 *
 * // Fetch all clients of a tenant with custom options
 * const allClients = await fetchAll(
 *   (params) => adapters.clients.list(tenantId, params),
 *   'clients',
 *   { cursorField: 'client_id', pageSize: 50 }
 * );
 * ```
 */
export async function fetchAll<T>(
  listFn: (params: ListParams) => Promise<unknown>,
  itemsKey: string,
  options: FetchAllOptions = {},
): Promise<T[]> {
  const {
    cursorField = "id",
    sortOrder = "asc",
    pageSize = 100,
    maxItems = 10000,
    allowTruncated = false,
    q,
  } = options;

  const fail = (reason: string): never => {
    throw new Error(
      `fetchAll: cannot read all "${itemsKey}" by "${cursorField}": ${reason}`,
    );
  };

  const cursorOf = (item: T): string => {
    const value = isRecord(item) ? item[cursorField] : undefined;
    return value === undefined || value === null
      ? fail("an item has no value for that field")
      : String(value);
  };

  const readPage = async (
    order: "asc" | "desc",
    perPage: number,
    position?: string,
  ): Promise<T[]> => {
    // No parentheses around `q`: the adapters' parsers do not know them.
    const query = [q, position].filter(Boolean).join(" AND ");
    const response = await listFn({
      per_page: perPage,
      page: 0, // Always use page 0 since we're doing cursor-based pagination
      sort: { sort_by: cursorField, sort_order: order },
      ...(query && { q: query }),
    });
    const items = isRecord(response) ? response[itemsKey] : undefined;
    return Array.isArray(items)
      ? items
      : fail("the response has no such array");
  };

  const after = (cursor: string) =>
    `${cursorField}:${sortOrder === "asc" ? ">" : "<"}${escapeLuceneValue(cursor)}`;
  const before = (cursor: string) =>
    `${cursorField}:${sortOrder === "asc" ? "<" : ">"}${escapeLuceneValue(cursor)}`;

  /**
   * Whether the list sorts by the cursor field and filters on it. Reading
   * backwards from the last item of a page must give the item right before it.
   * If it gives another one, the page was not the start of the sorted list; if
   * it gives none, the list did not understand the filter.
   *
   * The items are only compared for equality. Whether "a" comes before "B"
   * depends on the collation of the database, so checking the order here would
   * reject lists that are sorted correctly.
   */
  const honorsCursor = async (page: T[]): Promise<boolean> => {
    const last = page.at(-1);
    if (last === undefined) return true;
    const previous = page.at(-2);
    const [found] = await readPage(
      sortOrder === "asc" ? "desc" : "asc",
      1,
      before(cursorOf(last)),
    );
    return previous === undefined || found === undefined
      ? previous === found
      : cursorOf(previous) === cursorOf(found);
  };

  let page = await readPage(sortOrder, pageSize);

  if (page.length >= pageSize) {
    if (q && splitLuceneOrGroups(q).length > 1) {
      fail("a query with OR cannot be combined with a position in the list");
    }
    if (!(await honorsCursor(page))) {
      // A write between the two requests gives the same mismatch: look again.
      page = await readPage(sortOrder, pageSize);
      if (page.length >= pageSize && !(await honorsCursor(page))) {
        fail(
          "the list does not apply the requested sort, or not the filter on that field",
        );
      }
    }
  }

  const allItems: T[] = [];
  const seen = new Set<string>();

  while (page.length > 0) {
    allItems.push(...page);

    if (maxItems !== -1 && allItems.length > maxItems) {
      if (!allowTruncated) {
        fail(
          `there are more than ${maxItems} items (maxItems), and a part of the list was not asked for (allowTruncated)`,
        );
      }
      console.warn(
        `fetchAll: Reached maxItems limit (${maxItems}) for "${itemsKey}". There are more items.`,
      );
      return allItems.slice(0, maxItems);
    }

    const isLastPage = page.length < pageSize;
    // A first page that is also the last one is complete whatever is in it.
    if (isLastPage && seen.size === 0) break;

    let cursor = "";
    for (const item of page) {
      cursor = cursorOf(item);
      if (seen.has(cursor)) {
        fail(
          "the same value came twice, so it is not unique or the filter is not applied",
        );
      }
      seen.add(cursor);
    }
    if (isLastPage) break;

    page = await readPage(sortOrder, pageSize, after(cursor));
  }

  return allItems;
}
