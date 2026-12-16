import { describe, expect, it } from "vitest";
import {
  NETWORK_ERROR_MESSAGE,
  getErrorMessage,
  withErrorMessage,
} from "./errorMessage";

describe("getErrorMessage", () => {
  it("prefers the server's message in the body", () => {
    expect(
      getErrorMessage(
        { message: "HTTP 409", body: { message: "Role name taken" } },
        "x",
      ),
    ).toBe("Role name taken");
  });

  it("reads OAuth-style error bodies", () => {
    expect(
      getErrorMessage({ body: { error_description: "Bad scope" } }, "x"),
    ).toBe("Bad scope");
  });

  it("falls back to the error's own message", () => {
    expect(getErrorMessage(new Error("Network down"), "x")).toBe(
      "Network down",
    );
  });

  it("ignores HTML bodies and unknown values", () => {
    expect(getErrorMessage({ body: "<html>" }, "fallback")).toBe("fallback");
    expect(getErrorMessage(undefined, "fallback")).toBe("fallback");
  });
});

describe("withErrorMessage", () => {
  it("appends the detail to the prefix", () => {
    expect(withErrorMessage("Could not save", new Error("Too long"))).toBe(
      "Could not save: Too long",
    );
  });

  it("returns the prefix alone when there is no detail", () => {
    expect(withErrorMessage("Could not save", {})).toBe("Could not save");
  });
});

describe("network failures", () => {
  it("replaces the browser's fetch wording", () => {
    expect(getErrorMessage(new TypeError("Failed to fetch"), "x")).toBe(
      NETWORK_ERROR_MESSAGE,
    );
  });
});
