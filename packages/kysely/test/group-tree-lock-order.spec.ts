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

/** `kind:table` of a statement, e.g. `select:groups`. */
function statementOf(node: OperationNode): string | undefined {
  const [kind, table] = SelectQueryNode.is(node)
    ? ["select", tableOf(node.from?.froms[0])]
    : DeleteQueryNode.is(node)
      ? ["delete", tableOf(node.from.froms[0])]
      : UpdateQueryNode.is(node)
        ? ["update", tableOf(node.table)]
        : InsertQueryNode.is(node)
          ? ["insert", tableOf(node.into)]
          : [undefined, undefined];
  return kind && table ? `${kind}:${table}` : undefined;
}

const tableOfStatement = (statement: string) =>
  statement.slice(statement.indexOf(":") + 1);

async function setup() {
  const { db } = await getTestServer();
  const statements: string[] = [];
  let recording = false;
  const data = createAdapters(
    db.withPlugin({
      transformQuery(args) {
        const statement = statementOf(args.node);
        if (recording && statement) statements.push(statement);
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
    statements.length = 0;
    recording = true;
    try {
      await fn();
    } finally {
      recording = false;
    }
    return [...statements];
  };
  return { data, groups, setParent: groups.setParent.bind(groups), record };
}

/** Every `groups` statement runs before the first `group_closure` one. */
function expectGroupsBeforeClosure(statements: string[]) {
  const tables = statements.map(tableOfStatement);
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

    const statements = await record(() =>
      setParent(TENANT, child.id, parent.id),
    );

    // The locking reads of both groups come before any closure statement.
    // The final parent_id update touches only the moved group, which is
    // already locked, and does not count as one of them.
    const closureStart = statements.findIndex(
      (s) => tableOfStatement(s) === "group_closure",
    );
    expect(closureStart, statements.join(" → ")).toBeGreaterThan(-1);
    expect(
      statements.slice(0, closureStart).filter((s) => s === "select:groups"),
      statements.join(" → "),
    ).toHaveLength(2);
    expect(statements.slice(0, closureStart)).not.toContain("update:groups");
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

    const statements = await record(() =>
      groups.remove(TENANT, top!.id, { recursive: true }),
    );

    expectGroupsBeforeClosure(statements);
    const tables = statements.map(tableOfStatement);
    // Memberships and role assignments come after the group rows too.
    expect(tables.indexOf("user_groups")).toBeGreaterThan(
      tables.lastIndexOf("groups"),
    );
    expect(await groups.get(TENANT, bottom!.id)).toBeNull();
  });
});
