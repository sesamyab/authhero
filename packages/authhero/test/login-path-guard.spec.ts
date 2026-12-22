import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "../src");
// The one place that names the deprecated base path.
const ALLOWED = new Set(["login-path.ts"]);
// A URL or path under /u2: "/u2", `/u2/...` or a relative "u2/...".
const HARDCODED = /\/u2(?![\w-])|["'`]u2\//;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;

function hardcodedLines(file: string, source: string) {
  return source
    .split("\n")
    .flatMap((line, index) =>
      !COMMENT.test(line) && HARDCODED.test(line)
        ? [`${file}:${index + 1}: ${line.trim()}`]
        : [],
    );
}

describe("login base path guard", () => {
  it("recognises a hardcoded /u2 URL", () => {
    for (const line of [
      'redirect("/u2/login");',
      "const url = `/u2/continue?state=${state}`;",
      'new URL("u2/accept-invitation", issuer);',
      'const ROUTE_PREFIX = "/u2";',
    ]) {
      expect(hardcodedLines("x.ts", line), line).toHaveLength(1);
    }
    expect(
      hardcodedLines("x.ts", 'import x from "./u2-widget-page";'),
    ).toHaveLength(0);
  });

  it("finds none in src: use LOGIN_BASE_PATH from src/login-path.ts", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("paraglide"))
      .map((file) => relative(SRC, join(SRC, file)))
      .filter((file) => !ALLOWED.has(file))
      .flatMap((file) =>
        hardcodedLines(file, readFileSync(join(SRC, file), "utf8")),
      );

    expect(found).toEqual([]);
  });
});
