import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { CoreAdminContext, Form, RecordContextProvider } from "ra-core";
import { useWatch } from "react-hook-form";
import { getDefaultCodeTemplate } from "../hooks/hookConstants";
import { HandlerWarning } from "./handler-warning";

afterEach(cleanup);

const code = "exports.onExecuteCredentialsExchange = async () => {};";
const title = /This code does not export onExecuteCustomTokenExchange/;

function Trigger() {
  return <output>{String(useWatch({ name: "trigger_id" }))}</output>;
}

function renderWarning(
  values: Record<string, unknown>,
  {
    ignoreStarterCode,
    onSubmit = vi.fn(),
  }: { ignoreStarterCode?: boolean; onSubmit?: () => void } = {},
) {
  return render(
    <CoreAdminContext>
      <RecordContextProvider value={{ id: "act_1" }}>
        <Form defaultValues={values} onSubmit={onSubmit}>
          <HandlerWarning ignoreStarterCode={ignoreStarterCode} />
          <Trigger />
          <button type="submit">Save</button>
        </Form>
      </RecordContextProvider>
    </CoreAdminContext>,
  );
}

describe("HandlerWarning", () => {
  it("warns and switches to the trigger the code is written for", async () => {
    renderWarning({ code, trigger_id: "custom-token-exchange" });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(title);
    expect(alert.textContent).toContain(
      'The code exports onExecuteCredentialsExchange, which the "Credentials exchange" trigger runs.',
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Switch trigger to Credentials exchange",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("credentials-exchange");
  });

  it("does not block saving", async () => {
    const onSubmit = vi.fn();
    renderWarning({ code, trigger_id: "custom-token-exchange" }, { onSubmit });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });

  it("stays quiet for an inherited action", () => {
    renderWarning({
      code,
      trigger_id: "custom-token-exchange",
      inherit: true,
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores starter code only where it gets replaced", async () => {
    const values = {
      code: getDefaultCodeTemplate("credentials-exchange"),
      trigger_id: "custom-token-exchange",
    };
    renderWarning(values, { ignoreStarterCode: true });
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    renderWarning(values);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
