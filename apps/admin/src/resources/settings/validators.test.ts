import { describe, expect, it } from "vitest";
import {
  validateEmail,
  validateIdleWithin,
  validateLocale,
  validatePositiveHours,
  validateUrl,
} from "./validators";

describe("settings validators", () => {
  it("leave empty optional fields alone", () => {
    for (const validate of [
      validateEmail,
      validateUrl,
      validatePositiveHours,
      validateLocale,
    ]) {
      expect(validate("")).toBeUndefined();
      expect(validate(undefined)).toBeUndefined();
    }
  });

  it("checks email addresses", () => {
    expect(validateEmail("support@example.com")).toBeUndefined();
    expect(validateEmail("support@")).toBeTruthy();
  });

  it("wants full http(s) URLs", () => {
    expect(validateUrl("https://example.com/help")).toBeUndefined();
    expect(validateUrl("example.com")).toBeTruthy();
    expect(validateUrl("javascript:alert(1)")).toBeTruthy();
  });

  it("wants lifetimes above zero", () => {
    expect(validatePositiveHours(72)).toBeUndefined();
    expect(validatePositiveHours(0)).toBeTruthy();
    expect(validatePositiveHours(-1)).toBeTruthy();
  });

  it("keeps the idle timeout within the session lifetime", () => {
    const validate = validateIdleWithin("session_lifetime");
    expect(validate(72, { session_lifetime: 168 })).toBeUndefined();
    expect(validate(200, { session_lifetime: 168 })).toBeTruthy();
    expect(validate(200, {})).toBeUndefined();
  });

  it("checks language tags", () => {
    expect(validateLocale("en")).toBeUndefined();
    expect(validateLocale("pt-BR")).toBeUndefined();
    expect(validateLocale("English")).toBeTruthy();
  });
});

describe("eachItem", () => {
  it("names the first entry that fails", async () => {
    const { eachItem, validateLocale } = await import("./validators");
    const validate = eachItem(validateLocale);
    expect(validate(["en", "sv"], {})).toBeUndefined();
    expect(validate(["en", "English"], {})).toMatch(/^"English": /);
    expect(validate(undefined, {})).toBeUndefined();
  });
});
