import { describe, expect, it } from "vitest";
import {
  getDefaultCodeTemplate,
  triggerHandlerNames,
} from "../hooks/hookConstants";
import { ACTION_TRIGGER_IDS } from "./formMapping";
import { findHandlerMismatch } from "./handlerCheck";

const handler = "onExecuteCredentialsExchange";
const check = (code: string, trigger = "credentials-exchange") =>
  findHandlerMismatch(code, trigger);

describe("findHandlerMismatch", () => {
  it.each([
    ["an arrow function", `exports.${handler} = async (event, api) => {};`],
    ["a function expression", `exports.${handler} = async function () {};`],
    [
      "a function reference",
      `async function run() {} exports.${handler} = run;`,
    ],
    ["a computed name", `exports["${handler}"] = () => {};`],
    ["a chained assignment", `exports.other = exports.${handler} = () => {};`],
    [
      "a conditional assignment",
      `if (true) { exports.${handler} = () => {}; }`,
    ],
  ])("accepts %s", (_form, code) => {
    expect(check(code)).toBeNull();
  });

  it("accepts every starter template for its own trigger", () => {
    for (const id of ACTION_TRIGGER_IDS) {
      expect(findHandlerMismatch(getDefaultCodeTemplate(id), id)).toBeNull();
    }
  });

  it("names the expected handler and the trigger of the exported one", () => {
    expect(
      check(`exports.${handler} = () => {};`, "custom-token-exchange"),
    ).toEqual({
      expected: triggerHandlerNames["custom-token-exchange"],
      otherTriggers: [{ triggerId: "credentials-exchange", handler }],
      unsupportedSyntax: false,
    });
  });

  it("offers nothing to switch to for unknown exports", () => {
    expect(check("exports.somethingElse = () => {};")).toMatchObject({
      otherTriggers: [],
    });
    expect(check("const x = 1;")).toMatchObject({ otherTriggers: [] });
  });

  it.each([
    ["a line comment", `// exports.${handler} = () => {};\nconst x = 1;`],
    ["a block comment", `/* exports.${handler} = 1; */ const x = 1;`],
    ["a string", `const s = "exports.${handler} = () => {}";`],
    ["a template literal", `const s = \`exports.${handler} = 1\`;`],
    ["a property called exports", `a.exports.${handler} = () => {};`],
  ])("ignores %s", (_form, code) => {
    expect(check(code)).not.toBeNull();
  });

  it.each([
    ["module.exports", `module.exports = { ${handler}: async () => {} };`],
    ["export function", `export async function ${handler}() {}`],
    ["export const", `export const ${handler} = async () => {};`],
  ])("reports %s, which the executors don't support", (_form, code) => {
    expect(check(code)).toMatchObject({ unsupportedSyntax: true });
  });

  it.each([
    ["empty code", ""],
    ["only comments", "// TODO"],
    ["unfinished code", "exports.foo = async ("],
    ["a computed name it can't read", "exports[name] = () => {};"],
    ["Object.assign", `Object.assign(exports, { ${handler}() {} });`],
    ["an alias", `const e = exports; e.${handler} = () => {};`],
    ["eval", `eval("exports.${handler} = () => {}");`],
    ["array destructuring", `[exports.${handler}] = [() => {}];`],
    ["object destructuring", `({ a: exports.${handler} } = source);`],
    ["a rest target", `[...exports.${handler}] = [() => {}];`],
    ["a default in a pattern", `[exports.${handler} = () => {}] = [];`],
    ["a for...of target", `for (exports.${handler} of [() => {}]) {}`],
    ["a for...in target", `for (exports.${handler} in source) {}`],
  ])("stays quiet for %s", (_case, code) => {
    expect(check(code)).toBeNull();
  });

  it("stays quiet without a known trigger", () => {
    expect(findHandlerMismatch("const x = 1;", "")).toBeNull();
    expect(findHandlerMismatch("const x = 1;", "unknown")).toBeNull();
  });
});
