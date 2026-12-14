import { describe, it, expect } from "vitest";
import { richTextActionAttrs } from "../../../src/routes/universal-login/screens/rich-text-actions";

describe("richTextActionAttrs", () => {
  it("renders a non-submit button carrying its fields as data attributes", () => {
    const attrs = richTextActionAttrs({
      action: "remove_passkey",
      passkey_id: "pk_1",
    });
    expect(attrs).toContain('type="button"');
    expect(attrs).toContain("data-form-submit");
    expect(attrs).toContain('data-form-field-action="remove_passkey"');
    expect(attrs).toContain('data-form-field-passkey_id="pk_1"');
  });

  it("escapes values so they cannot break out of the attribute", () => {
    const attrs = richTextActionAttrs(
      { action: 'unlink_account:x:"><script>' },
      {
        prompt: {
          text: 'Name "it"',
          field: "friendly_name",
          defaultValue: "<b>",
        },
      },
    );
    expect(attrs).not.toContain("<script>");
    expect(attrs).not.toContain("<b>");
    expect(attrs).not.toContain('"it"');
    expect(attrs).toContain('data-form-prompt-field="friendly_name"');
  });

  it("rejects field names an HTML attribute cannot carry", () => {
    expect(() => richTextActionAttrs({ passkeyId: "x" })).toThrow();
    expect(() => richTextActionAttrs({ 'a" onclick="x': "x" })).toThrow();
  });
});
