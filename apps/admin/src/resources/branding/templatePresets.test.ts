import { describe, expect, it } from "vitest";
import {
  STANDARD_TEMPLATE,
  TEMPLATE_PRESETS,
  findPreset,
} from "./templatePresets";

describe("template presets", () => {
  it("has unique ids and names", () => {
    const ids = TEMPLATE_PRESETS.map((p) => p.id);
    const names = TEMPLATE_PRESETS.map((p) => p.name);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
  });

  it("mounts the widget in every preset", () => {
    for (const preset of TEMPLATE_PRESETS) {
      expect(preset.body).toMatch(
        /\{%-?\s*auth0\s*:\s*widget(?:\s[^%]*)?-?%\}/,
      );
    }
  });

  it("uses only Liquid tags: no free HTML, styles or text", () => {
    for (const preset of TEMPLATE_PRESETS) {
      const withoutTags = preset.body.replace(/\{%[\s\S]*?%\}/g, "").trim();
      expect(withoutTags).toBe("");
    }
  });

  it("closes every block tag it opens", () => {
    for (const preset of TEMPLATE_PRESETS) {
      for (const block of ["bar", "layout"]) {
        const open = preset.body.match(
          new RegExp(`\\{%-?\\s*authhero:${block}\\b`, "g"),
        );
        const close = preset.body.match(
          new RegExp(`\\{%-?\\s*endauthhero:${block}\\b`, "g"),
        );
        expect(open?.length ?? 0).toBe(close?.length ?? 0);
      }
    }
  });

  it("starts with the standard template", () => {
    expect(TEMPLATE_PRESETS[0]?.body).toBe(STANDARD_TEMPLATE);
  });

  it("finds a preset by body, ignoring surrounding whitespace", () => {
    expect(findPreset(`\n${STANDARD_TEMPLATE}  `)?.id).toBe("standard");
    expect(findPreset("{% auth0:widget %}<p>custom</p>")).toBeUndefined();
  });
});
