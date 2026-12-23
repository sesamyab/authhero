import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");

// Bundlers include dynamic imports too, so one import of the signer or
// verifier would put xml-crypto and node:crypto in every deployment.
const FORBIDDEN =
  /(?:from|import|require)\s*\(?\s*["'](?:@authhero\/saml(?!\/core["'])[^"']*|xml-crypto|@xmldom\/xmldom)["']/;

describe("SAML bundle size", () => {
  it("imports only @authhero/saml/core, never xml-crypto", () => {
    const offenders = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) =>
        // Doc comments show the import that deployments write themselves.
        FORBIDDEN.test(
          readFileSync(path.join(SRC, file), "utf8").replace(
            /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
            "",
          ),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
