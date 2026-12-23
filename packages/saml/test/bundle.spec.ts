import path from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";

const XML_CRYPTO = ["xml-crypto", "@xmldom/xmldom"];

/** The entry's bundled code; xml-crypto shows up as an external import. */
async function bundle(entry: string) {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: path.resolve(__dirname, "../src", entry),
        formats: ["es"],
        fileName: "out",
      },
      rollupOptions: { external: ["@hono/zod-openapi", ...XML_CRYPTO] },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  return outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .map((chunk) => (chunk.type === "chunk" ? chunk.code : ""))
    .join("\n");
}

describe("bundle contents", () => {
  it("keeps xml-crypto out of @authhero/saml/core", async () => {
    const code = await bundle("core.ts");
    expect(code).toContain("createSamlResponse");
    for (const id of XML_CRYPTO) expect(code).not.toContain(id);
  });

  it("loads xml-crypto from the local signer", async () => {
    expect(await bundle("local-signer.ts")).toContain("xml-crypto");
  });
});
