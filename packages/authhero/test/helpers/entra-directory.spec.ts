import { describe, it, expect } from "vitest";
import {
  entraDirectory,
  isEntraEmailTrusted,
  isTokenFromDirectory,
} from "../../src/helpers/entra-directory";

const DIRECTORY = "8eaef023-2b34-4da1-9baa-8bc8c9d6a490";
const CONSUMERS = "9188040d-6c67-4c5b-b112-36a304b66dad";

function token(tid: string, extra: Record<string, unknown> = {}) {
  return {
    tid,
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    ...extra,
  };
}

describe("entraDirectory", () => {
  it.each([
    undefined,
    "",
    "  ",
    "common",
    "organizations",
    " Organizations ",
    "CONSUMERS",
    CONSUMERS,
    "not a directory",
    "contoso",
    "https://login.microsoftonline.com/contoso.com",
    `${DIRECTORY}x`,
  ])("%j names no single directory", (realms) => {
    expect(entraDirectory(realms)).toEqual({ kind: "any" });
  });

  it.each([DIRECTORY, ` ${DIRECTORY.toUpperCase()} `])(
    "%j is a directory id",
    (realms) => {
      expect(entraDirectory(realms)).toEqual({ kind: "id", id: DIRECTORY });
    },
  );

  it.each([
    ["contoso.com", "contoso.com"],
    [" Contoso.OnMicrosoft.com ", "contoso.onmicrosoft.com"],
    ["sub.example.co.uk", "sub.example.co.uk"],
  ])("%j is a domain", (realms, domain) => {
    expect(entraDirectory(realms)).toEqual({ kind: "domain", domain });
  });
});

describe("isTokenFromDirectory", () => {
  const byId = entraDirectory(DIRECTORY);
  const byDomain = entraDirectory("contoso.com");

  it("accepts a token of the named directory", () => {
    expect(isTokenFromDirectory(byId, token(DIRECTORY))).toBe(true);
    expect(isTokenFromDirectory(byId, token(DIRECTORY.toUpperCase()))).toBe(
      true,
    );
    expect(isTokenFromDirectory(byDomain, token(DIRECTORY))).toBe(true);
  });

  it("refuses a token of another directory", () => {
    const other = "72f988bf-86f1-41af-91ab-2d7cd011db47";
    expect(isTokenFromDirectory(byId, token(other))).toBe(false);
  });

  it("refuses a token whose issuer is not its directory", () => {
    const claims = {
      tid: DIRECTORY,
      iss: "https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0",
    };
    expect(isTokenFromDirectory(byId, claims)).toBe(false);
    expect(isTokenFromDirectory(byDomain, claims)).toBe(false);
  });

  it("refuses personal-account tokens and tokens without a directory", () => {
    expect(isTokenFromDirectory(byDomain, token(CONSUMERS))).toBe(false);
    expect(isTokenFromDirectory(byDomain, {})).toBe(false);
    expect(isTokenFromDirectory(byDomain, token("contoso"))).toBe(false);
  });

  it("never accepts for a connection without a directory", () => {
    expect(
      isTokenFromDirectory(entraDirectory("organizations"), token(DIRECTORY)),
    ).toBe(false);
  });
});

describe("isEntraEmailTrusted", () => {
  const connection = { options: { realms: DIRECTORY } };

  it("trusts the email of a token from the named directory", () => {
    expect(isEntraEmailTrusted(connection, token(DIRECTORY))).toBe(true);
    expect(
      isEntraEmailTrusted(connection, token(DIRECTORY, { xms_edov: true })),
    ).toBe(true);
  });

  it("does not trust it when Microsoft flags the domain as unverified", () => {
    expect(
      isEntraEmailTrusted(connection, token(DIRECTORY, { xms_edov: false })),
    ).toBe(false);
  });

  it("does not trust it without the token's claims", () => {
    expect(isEntraEmailTrusted(connection, null)).toBe(false);
  });
});
