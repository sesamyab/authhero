import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  CoreAdminContext,
  Form,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { ActionInput } from "./action-input";
import type { ActionRecord } from "../action-triggers/bindings";

afterEach(cleanup);

function renderPicker(actions: ActionRecord[]) {
  const dataProvider = testDataProvider({
    getList: vi
      .fn()
      .mockResolvedValue({ data: actions, total: actions.length }),
  });
  render(
    <TestMemoryRouter>
      <CoreAdminContext dataProvider={dataProvider}>
        <Form defaultValues={{ trigger_id: "credentials-exchange" }}>
          <ActionInput />
        </Form>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
}

describe("ActionInput", () => {
  it("explains why no action is offered", async () => {
    renderPicker([
      {
        id: "a",
        name: "A",
        supported_triggers: [{ id: "custom-token-exchange" }],
      },
    ]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "No action supports Credentials exchange",
    );
    expect(alert.textContent).toContain("trigger decides");
  });

  it("says nothing when an action supports the trigger", async () => {
    renderPicker([
      {
        id: "a",
        name: "A",
        supported_triggers: [{ id: "credentials-exchange" }],
      },
    ]);
    expect(await screen.findByRole("combobox")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
