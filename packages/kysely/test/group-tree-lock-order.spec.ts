import { describe, expect, it } from "vitest";
import {
  DeleteQueryNode,
  InsertQueryNode,
  type OperationNode,
  SelectQueryNode,
  TableNode,
  UpdateQueryNode,
} from "kysely";
import { getTestServer } from "./helpers/test-server";
import createAdapters from "../src";

const TENANT = "tenantId";

// Kysely group writes take MySQL row locks in one order: the `groups` rows
// first, then what hangs off them (phase 1: createGroupsAdapter). Tree
// changes (#1883 phase 2) follow it after the tenant-row lock: every `groups`
// row they lock comes before the first `group_closure` row. SQLite takes no
// row locks, so this checks the order of the statements that lock on MySQL.

function tableOf(node: OperationNode | undefined): string | undefined {
  return node && TableNode.is(node) ? node.table.identifier.name : undefined;
}

function tableOfQuery(node: OperationNode): string | undefined {
  if (SelectQueryNode.is(node)) return tableOf(node.from?.froms[0]);
  if (DeleteQueryNode.is(node)) return tableOf(node.from.froms[0]);
  if (UpdateQueryNode.is(node)) return tableOf(node.table);
  if (InsertQueryNode.is(node)) return tableOf(node.into);
  return undefined;
}

async function setup() {
  const { db } = await getTestServer();
  const tables: string[] = [];
  let recording = false;
  const data = createAdapters(
    db.withPlugin({
      transformQuery(args) {
        const table = tableOfQuery(args.node);
        if (recording && table) tables.push(table);
        return args.node;
      },
      async transformResult(args) {
        return args.result;
      },
    }),
  );
  await data.tenants.create({
    id: TENANT,
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  const groups = data.groups;
  if (!groups?.setParent) throw new Error("kysely implements nested groups");
  const record = async (fn: () => Promise<unknown>) => {
    tables.length = 0;
    recording = true;
    try {
      await fn();
    } finally {
      recording = false;
    }
    return [...tables];
  };
  return { data, groups, setParent: groups.setParent.bind(groups), record };
}

/** Every `groups` statement runs before the first `group_closure` one. */
function expectGroupsBeforeClosure(tables: string[]) {
  const firstClosure = tables.indexOf("group_closure");
  const lastGroups = tables.lastIndexOf("groups");
  expect(firstClosure, tables.join(" → ")).toBeGreaterThan(-1);
  expect(lastGroups, tables.join(" → ")).toBeLessThan(firstClosure);
}

describe("kysely group tree lock order", () => {
  it("locks both group rows before the closure when moving a group", async () => {
    const { groups, setParent, record } = await setup();
    const parent = await groups.create(TENANT, { name: "Parent" });
    const child = await groups.create(TENANT, { name: "Child" });

    const tables = await record(() => setParent(TENANT, child.id, parent.id));

    // The final parent_id update touches only the moved group, which is
    // already locked; the reads before the closure lock both groups.
    const closureStart = tables.indexOf("group_closure");
    expect(
      tables.slice(0, closureStart).filter((t) => t === "groups"),
    ).toHaveLength(2);
  });

  it("locks the whole subtree's group rows before the closure when deleting it", async () => {
    const { groups, setParent, record } = await setup();
    const [top, middle, bottom] = await Promise.all(
      ["Top", "Middle", "Bottom"].map((name) =>
        groups.create(TENANT, { name }),
      ),
    );
    await setParent(TENANT, middle!.id, top!.id);
    await setParent(TENANT, bottom!.id, middle!.id);

    const tables = await record(() =>
      groups.remove(TENANT, top!.id, { recursive: true }),
    );

    expectGroupsBeforeClosure(tables);
    // Memberships and role assignments come after the group rows too.
    expect(tables.indexOf("user_groups")).toBeGreaterThan(
      tables.lastIndexOf("groups"),
    );
    expect(await groups.get(TENANT, bottom!.id)).toBeNull();
  });
});
