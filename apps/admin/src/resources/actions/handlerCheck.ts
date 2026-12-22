/**
 * Does an action's code export the handler its trigger runs?
 *
 * The code executors run the code with a local `const exports = {}` and then
 * call `exports[handlerName]`. There is no `module`, and `export` statements
 * are a syntax error there, so only assignments on `exports` count.
 *
 * The result drives a warning, so anything that can't be decided statically
 * answers "no problem".
 */

import { parse, type AnyNode } from "acorn";
import { triggerHandlerNames } from "../hooks/hookConstants";
import { ACTION_TRIGGER_IDS } from "./formMapping";

export interface HandlerMismatch {
  /** The handler the selected trigger runs. */
  expected: string;
  /** Other triggers whose handler the code does export. */
  otherTriggers: { triggerId: string; handler: string }[];
  /** The code uses `module.exports` or `export`, which actions don't have. */
  unsupportedSyntax: boolean;
}

export function findHandlerMismatch(
  code: string,
  triggerId: string,
): HandlerMismatch | null {
  const expected = triggerHandlerNames[triggerId];
  if (!expected) return null;

  const script = parseCode(code, "script");
  const program = script ?? parseCode(code, "module");
  // Unfinished code, or nothing but comments.
  if (!program || program.body.length === 0) return null;

  // Code that only parses as a module never runs as an action.
  if (!script) {
    const usesExport = program.body.some((statement) =>
      statement.type.startsWith("Export"),
    );
    return usesExport
      ? { expected, otherTriggers: [], unsupportedSyntax: true }
      : null;
  }

  const exported = new Set<string>();
  let unsure = false;
  let usesModuleExports = false;

  walk(program, undefined, (node, parent) => {
    if (node.type === "WithStatement") unsure = true;
    if (node.type !== "Identifier") return;
    if (node.name === "eval") unsure = true;
    if (node.name === "module" && parent?.type === "MemberExpression") {
      if (parent.object === node) usesModuleExports = true;
    }
    if (node.name !== "exports") return;
    // `exports` handed around (aliased, passed to Object.assign, spread)
    // could be filled in ways we can't follow.
    if (parent?.type !== "MemberExpression" || parent.object !== node) {
      unsure = true;
    }
  });

  walk(program, undefined, (node) => {
    // Destructuring and loop targets write `exports` too; we don't follow them.
    if (writeTargets(node).some(isExportsMember)) unsure = true;
    if (node.type !== "AssignmentExpression") return;
    const { left } = node;
    if (left.type !== "MemberExpression" || !isExportsMember(left)) return;
    if (!left.computed && left.property.type === "Identifier") {
      exported.add(left.property.name);
    } else if (
      left.property.type === "Literal" &&
      typeof left.property.value === "string"
    ) {
      exported.add(left.property.value);
    } else {
      unsure = true;
    }
  });

  if (unsure || exported.has(expected)) return null;

  return {
    expected,
    otherTriggers: ACTION_TRIGGER_IDS.flatMap((id) => {
      const handler = triggerHandlerNames[id];
      return handler && exported.has(handler)
        ? [{ triggerId: id, handler }]
        : [];
    }),
    unsupportedSyntax: usesModuleExports,
  };
}

function isExportsMember(node: AnyNode | null): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    node.object.name === "exports"
  );
}

/** What a node assigns to, other than through a plain assignment. */
function writeTargets(node: AnyNode): (AnyNode | null)[] {
  switch (node.type) {
    case "ArrayPattern":
      return node.elements;
    case "ObjectPattern":
      return node.properties.map((property) =>
        property.type === "Property" ? property.value : property.argument,
      );
    case "RestElement":
      return [node.argument];
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return [node.left];
    default:
      return [];
  }
}

function parseCode(code: string, sourceType: "script" | "module") {
  try {
    return parse(code, {
      ecmaVersion: "latest",
      sourceType,
      // The executors wrap the code in a function.
      allowReturnOutsideFunction: true,
    });
  } catch {
    return undefined;
  }
}

function isNode(value: unknown): value is AnyNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

/** Visits every node, leaving out property names (`a.exports`, `{ exports: 1 }`). */
function walk(
  node: AnyNode,
  parent: AnyNode | undefined,
  visit: (node: AnyNode, parent: AnyNode | undefined) => void,
): void {
  visit(node, parent);
  const skip =
    node.type === "MemberExpression" && !node.computed
      ? "property"
      : (node.type === "Property" ||
            node.type === "MethodDefinition" ||
            node.type === "PropertyDefinition") &&
          !node.computed
        ? "key"
        : undefined;
  for (const [key, value] of Object.entries(node)) {
    if (key === skip) continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) walk(child, node, visit);
    }
  }
}
