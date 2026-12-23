import { afterEach, describe, expect, it, vi } from "vitest";
import { ListParams, splitRangeClauses } from "@authhero/adapter-interfaces";
import { fetchAll } from "../../src/utils/fetchAll";

interface Row {
  id: string;
}

interface ListOptions {
  /** Stands in for the collation of the database. */
  compare?: (a: string, b: string) => number;
  ignoreSort?: boolean;
  /** What the list does with a `>` or `<` clause. */
  range?: "apply" | "ignore" | "match nothing";
}

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function createList(ids: string[], options: ListOptions = {}) {
  const { compare = binary, ignoreSort = false, range = "apply" } = options;
  return vi.fn(async (params: ListParams) => {
    const { ranges } = splitRangeClauses(params.q ?? "", "id");
    let rows = ids.filter(
      (id) =>
        range === "ignore" ||
        ranges.every(
          ({ operator, value }) =>
            range === "apply" &&
            (operator === ">"
              ? compare(id, value) > 0
              : compare(id, value) < 0),
        ),
    );
    if (!ignoreSort) {
      rows = [...rows].sort(compare);
      if (params.sort?.sort_order === "desc") rows.reverse();
    }
    return { rows: rows.slice(0, params.per_page).map((id) => ({ id })) };
  });
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `row-${String(i).padStart(4, "0")}`);
// Neither ascending nor descending; 7 is coprime with the counts used here.
const shuffled = (count: number) => {
  const ids = numbered(count);
  return ids.map((_, i) => ids[(i * 7) % count] ?? "");
};
const read = async (
  list: ReturnType<typeof createList>,
  options: Parameters<typeof fetchAll>[2] = {},
) =>
  (await fetchAll<Row>(list, "rows", { pageSize: 10, ...options })).map(
    (row) => row.id,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchAll", () => {
  it.each([0, 1, 9, 10, 11, 20, 25])(
    "returns all of %i rows",
    async (count) => {
      expect(await read(createList(shuffled(count)))).toEqual(numbered(count));
    },
  );

  it("reads in descending order and with a page size of one", async () => {
    expect(await read(createList(shuffled(25)), { sortOrder: "desc" })).toEqual(
      numbered(25).reverse(),
    );
    expect(await read(createList(shuffled(5)), { pageSize: 1 })).toEqual(
      numbered(5),
    );
  });

  it("makes one request for a list that fits in one page", async () => {
    const list = createList(shuffled(9), { ignoreSort: true });
    expect(await read(list)).toHaveLength(9);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("checks the list once, not on every page", async () => {
    const list = createList(shuffled(45));
    await read(list);
    expect(list).toHaveBeenCalledTimes(6);
  });

  it("adds the position to the caller's query without parentheses", async () => {
    const list = createList(shuffled(11));
    await read(list, { q: "scope:shared" });
    expect(list.mock.calls.map(([params]) => params.q)).toEqual([
      "scope:shared",
      'scope:shared AND id:<"row-0009"',
      'scope:shared AND id:>"row-0009"',
    ]);
  });

  it("fails when the list ignores the sort", async () => {
    await expect(
      read(createList(shuffled(25), { ignoreSort: true })),
    ).rejects.toThrow(/does not apply the requested sort/);
  });

  it("fails when the unsorted page happens to be in order", async () => {
    // Ascending, but row-0009 up to row-0023 are not in it.
    const ids = numbered(25);
    const page = [...ids.slice(0, 9), "row-0024"];
    const rest = ids.filter((id) => !page.includes(id));
    await expect(
      read(createList([...page, ...rest], { ignoreSort: true })),
    ).rejects.toThrow(/does not apply the requested sort/);
  });

  it.each(["ignore", "match nothing"] as const)(
    "fails when the list sorts but the position filter does this: %s",
    async (range) => {
      await expect(read(createList(shuffled(25), { range }))).rejects.toThrow(
        /not the filter on that field/,
      );
    },
  );

  it("accepts an order that differs from JavaScript string comparison", async () => {
    // A case-insensitive collation, as MySQL uses by default.
    const compare = (a: string, b: string) =>
      binary(a.toLowerCase(), b.toLowerCase());
    const ids = numbered(25).map((id, i) => (i % 2 ? id.toUpperCase() : id));
    const result = await read(createList(ids, { compare }));
    expect(result).toEqual(ids);
    expect(result).not.toEqual([...ids].sort());
  });

  it("looks again when a row is written during the check", async () => {
    const ids = shuffled(25);
    const inner = createList(ids);
    let calls = 0;
    const list = vi.fn(async (params: ListParams) => {
      // Lands right before the last row of the page that was just read.
      if (++calls === 2) ids.push("row-0008b");
      return inner(params);
    });
    const rows = await fetchAll<Row>(list, "rows", { pageSize: 10 });
    expect(rows).toHaveLength(26);
  });

  it("fails on a cursor field that is not in the items", async () => {
    await expect(
      read(createList(shuffled(25)), { cursorField: "client_id" }),
    ).rejects.toThrow(/no value for that field/);
  });

  it("fails when the response has no such array", async () => {
    await expect(fetchAll(createList([]), "row")).rejects.toThrow(
      /no such array/,
    );
  });

  it("fails on a query with OR once a second page is needed", async () => {
    const options = { q: "a:1 OR b:2" };
    expect(await read(createList(shuffled(9)), options)).toHaveLength(9);
    await expect(read(createList(shuffled(10)), options)).rejects.toThrow(/OR/);
  });

  describe("maxItems", () => {
    it("fails when there are more items", async () => {
      await expect(
        read(createList(shuffled(25)), { maxItems: 20 }),
      ).rejects.toThrow(/more than 20 items/);
    });

    it("returns a list of exactly maxItems", async () => {
      expect(
        await read(createList(shuffled(20)), { maxItems: 20 }),
      ).toHaveLength(20);
    });

    it("cuts the list off with a warning when the caller allows it", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(
        await read(createList(shuffled(25)), {
          maxItems: 15,
          allowTruncated: true,
        }),
      ).toEqual(numbered(15));
      expect(warn).toHaveBeenCalledOnce();
    });

    it("reads without a limit when set to -1", async () => {
      expect(
        await read(createList(shuffled(25)), { maxItems: -1 }),
      ).toHaveLength(25);
    });
  });
});
