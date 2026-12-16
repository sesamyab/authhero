import { describe, expect, it } from "vitest";
import { composeDocumentTitle } from "./DocumentTitle";

describe("composeDocumentTitle", () => {
  it("puts the section before the app name", () => {
    expect(composeDocumentTitle("Users", "Acme Console")).toBe(
      "Users - Acme Console",
    );
  });

  it("is the app name alone without a section", () => {
    expect(composeDocumentTitle(null, "Acme Console")).toBe("Acme Console");
  });
});
