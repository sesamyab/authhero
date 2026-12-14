import { describe, it, expect } from "vitest";
import { getTestServer } from "../../helpers/test-server";

async function getErrorPage(query: Record<string, string>) {
  const { u2App, env } = await getTestServer();
  const qs = new URLSearchParams(query).toString();
  return u2App.request(
    `/error${qs ? `?${qs}` : ""}`,
    { headers: { "tenant-id": "tenantId" } },
    env,
  );
}

describe("error page", () => {
  it("should render a branded error page for state_not_found", async () => {
    const response = await getErrorPage({ error: "state_not_found" });

    expect(response.status).toEqual(400);
    const html = await response.text();
    expect(html).toContain("Something went wrong");
    expect(html).toContain(
      "Your login session has expired or is invalid. Please go back to the application and try signing in again.",
    );
  });

  it("should render a branded error page for session_not_found", async () => {
    const response = await getErrorPage({ error: "session_not_found" });

    expect(response.status).toEqual(400);
    const html = await response.text();
    expect(html).toContain(
      "Your login session has expired. Please return to the application and try again.",
    );
  });

  it("should use error_description when provided", async () => {
    const response = await getErrorPage({
      error: "custom_error",
      error_description: "A custom error message",
    });

    expect(response.status).toEqual(400);
    const html = await response.text();
    expect(html).toContain("A custom error message");
  });

  it("should render a default message when no error params provided", async () => {
    const response = await getErrorPage({});

    expect(response.status).toEqual(400);
    const html = await response.text();
    expect(html).toContain(
      "An unexpected error occurred. Please try again later.",
    );
  });
});
