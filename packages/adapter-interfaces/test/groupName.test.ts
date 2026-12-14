import { describe, expect, it } from "vitest";
import {
  GROUP_NAME_CHARACTERS_MESSAGE,
  GROUP_NAME_LENGTH_MESSAGE,
  groupInsertSchema,
  groupNameError,
  SYNCED_GROUP_NAME_MAX_LENGTH,
  groupNameLength,
  groupUpdateSchema,
} from "../src";

describe("group names", () => {
  it("accepts every printable ASCII name valid under the Auth0 rule", () => {
    let printable = "";
    for (let code = 0x20; code <= 0x7e; code++) {
      printable += String.fromCharCode(code);
    }
    expect(groupNameError(printable)).toBeUndefined();
    expect(groupNameError(" ")).toBeUndefined();
    expect(groupNameError(" Eng ")).toBeUndefined();
    expect(groupNameError("a".repeat(128))).toBeUndefined();
  });

  it.each([
    ["Swedish", "Säljare åäö ÅÄÖ"],
    ["Japanese", "営業チーム"],
    ["emoji", "🚀 Launch"],
    ["emoji ZWJ sequence", "👩\u200D💻 Developers"],
    [
      "subdivision flag (tag characters)",
      "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} Scotland",
    ],
    ["Persian with ZWNJ", "می\u200Cخواهم"],
    ["Arabic", "فريق المبيعات"],
    ["decomposed ä", "Sa\u0308ljare"],
    ["ideographic space", "営業\u3000東京"],
    ["no-break space", "Sales\u00A0EMEA"],
  ])("accepts %s", (_, name) => {
    expect(groupNameError(name)).toBeUndefined();
  });

  it.each([
    ["empty", ""],
    ["NUL", "a\u0000b"],
    ["tab", "a\tb"],
    ["line feed", "a\nb"],
    ["carriage return", "a\rb"],
    ["DEL", "a\u007Fb"],
    ["C1 control (NEL)", "a\u0085b"],
    ["line separator", "a\u2028b"],
    ["paragraph separator", "a\u2029b"],
    ["right-to-left override", "a\u202Eb"],
    ["left-to-right isolate", "a\u2066b"],
    ["left-to-right mark", "a\u200Eb"],
    ["zero-width space", "a\u200Bb"],
    ["soft hyphen", "a\u00ADb"],
    ["byte-order mark", "\uFEFFab"],
    ["word joiner", "a\u2060b"],
    ["unpaired high surrogate", "a\uD83Db"],
    ["unpaired low surrogate", "a\uDE80b"],
  ])("rejects %s", (_, name) => {
    expect(groupNameError(name)).toBeDefined();
  });

  it("counts length in code points, not UTF-16 units", () => {
    expect(groupNameLength("🚀")).toBe(1);
    expect("🚀".length).toBe(2);
    expect(groupNameLength("a\uD83D")).toBe(2);
    expect(groupNameError("🚀".repeat(128))).toBeUndefined();
    expect(groupNameError("営".repeat(128))).toBeUndefined();
    expect(groupNameError("🚀".repeat(129))).toBe(GROUP_NAME_LENGTH_MESSAGE);
    expect(groupNameError("a".repeat(129))).toBe(GROUP_NAME_LENGTH_MESSAGE);
    expect(groupNameError("a\u0000")).toBe(GROUP_NAME_CHARACTERS_MESSAGE);
  });

  it("applies the rule in the insert and update schemas", () => {
    const insert = groupInsertSchema.safeParse({ name: "Säljare" });
    expect(insert.success && insert.data.name).toBe("Säljare");
    expect(groupInsertSchema.safeParse({ name: "a\nb" }).success).toBe(false);
    expect(groupInsertSchema.safeParse({ name: "" }).success).toBe(false);
    expect(
      groupUpdateSchema.safeParse({ name: "🚀".repeat(128) }).success,
    ).toBe(true);
    expect(groupUpdateSchema.safeParse({ name: "a\u202Eb" }).success).toBe(
      false,
    );
    // Not normalized: the decomposed spelling comes back as sent.
    const decomposed = groupInsertSchema.safeParse({ name: "Sa\u0308ljare" });
    expect(decomposed.success && decomposed.data.name).toBe("Sa\u0308ljare");
  });

  it("allows a longer name for synced groups, with the same characters", () => {
    const name = "å".repeat(SYNCED_GROUP_NAME_MAX_LENGTH);
    expect(groupNameError(name)).toBeDefined();
    expect(groupNameError(name, SYNCED_GROUP_NAME_MAX_LENGTH)).toBeUndefined();
    expect(groupNameError(`${name}å`, SYNCED_GROUP_NAME_MAX_LENGTH)).toBe(
      "must be 1–150 characters",
    );
    expect(groupNameError("a\u202Eb", SYNCED_GROUP_NAME_MAX_LENGTH)).toBe(
      groupNameError("a\u202Eb"),
    );
  });
});
