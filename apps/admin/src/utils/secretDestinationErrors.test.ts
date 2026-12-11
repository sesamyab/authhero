import { describe, it, expect } from "vitest";
import { HttpError } from "ra-core";
import {
  secretDestinationFieldErrors,
  withSecretFieldErrors,
} from "./secretDestinationErrors";

// The shape the management SDK throws for a 400.
function sdkError(message: string, statusCode = 400) {
  return Object.assign(new Error("BadRequestError"), {
    statusCode,
    body: {
      statusCode,
      error: "Bad Request",
      message,
      errorCode: "invalid_body",
    },
  });
}

describe("secretDestinationFieldErrors", () => {
  it("maps each secret to a field error", () => {
    expect(
      secretDestinationFieldErrors(
        sdkError(
          "options.client_secret, options.configuration.client_secret must be provided when options.token_endpoint changes",
        ),
      ),
    ).toEqual({
      "options.client_secret":
        "Enter this secret again: it is only kept while options.token_endpoint stays the same.",
      "options.configuration.client_secret":
        "Enter this secret again: it is only kept while options.token_endpoint stays the same.",
    });
  });

  it("reads a JSON string body", () => {
    const error = Object.assign(new Error("x"), {
      status: 400,
      body: JSON.stringify({
        message:
          "options.twilio_token must be provided when options.twilio_sid changes",
      }),
    });
    expect(secretDestinationFieldErrors(error)).toEqual({
      "options.twilio_token":
        "Enter this secret again: it is only kept while options.twilio_sid stays the same.",
    });
  });

  it("ignores other errors", () => {
    expect(secretDestinationFieldErrors(sdkError("Bad name"))).toBeUndefined();
    expect(
      secretDestinationFieldErrors(
        sdkError("options.client_secret must be provided when x changes", 409),
      ),
    ).toBeUndefined();
    expect(secretDestinationFieldErrors(new Error("network"))).toBeUndefined();
  });
});

describe("withSecretFieldErrors", () => {
  it("rethrows as an HttpError with form errors", () => {
    let thrown: unknown;
    try {
      withSecretFieldErrors(
        sdkError(
          "options.client_secret must be provided when options.issuer changes",
        ),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    expect(thrown).toMatchObject({
      status: 400,
      body: { errors: { "options.client_secret": expect.any(String) } },
    });
  });

  it("rethrows anything else unchanged", () => {
    const error = new Error("boom");
    expect(() => withSecretFieldErrors(error)).toThrow(error);
  });
});
