import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CoreAdminContext,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { Route, Routes } from "react-router-dom";
import { installDomPolyfills } from "@/test/helpers";
import { MfaEdit } from "./edit";

// Uses a react-router copy the test router does not provide; not under test.
vi.mock("@/components/admin/cancel-button", () => ({
  CancelButton: () => null,
}));

beforeAll(installDomPolyfills);
afterEach(cleanup);

// What the management API returns in place of the stored auth token.
const MASK = "********";

type MfaRecord = { mfa: { twilio: Record<string, unknown> } };

async function renderSmsTab() {
  const update = vi.fn((_resource: string, params: { data: MfaRecord }) =>
    Promise.resolve({ data: { ...params.data, id: "mfa" } }),
  );
  const record = {
    id: "mfa",
    mfa: {
      sms_provider: { provider: "twilio" },
      twilio: { sid: "AC123", auth_token: MASK, from: "+15550100" },
    },
  };
  render(
    <TestMemoryRouter initialEntries={["/mfa/mfa?tab=sms"]}>
      <CoreAdminContext
        dataProvider={testDataProvider({
          getOne: () => Promise.resolve({ data: record }) as never,
          getList: () => Promise.resolve({ data: [], total: 0 }),
          update: update as never,
        })}
      >
        <ResourceContextProvider value="mfa">
          <Routes>
            <Route path="/mfa/:id" element={<MfaEdit />} />
          </Routes>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return {
    update,
    token: await screen.findByLabelText<HTMLInputElement>("Auth token"),
  };
}

async function savedTwilio(
  update: Awaited<ReturnType<typeof renderSmsTab>>["update"],
) {
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
  await waitFor(() => expect(update).toHaveBeenCalled());
  return update.mock.calls[0]![1].data.mfa.twilio;
}

describe("MfaEdit with a masked Twilio auth token", () => {
  it("shows that a token is stored, without offering the mask as its value", async () => {
    const { token } = await renderSmsTab();

    expect(token.value).toBe("");
    expect(token.placeholder).toBe(MASK);
    expect(
      screen.getByText("Leave blank to keep the current value"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy secret" })).toBeNull();
  });

  it("sends the mask back when the token is untouched", async () => {
    const { update } = await renderSmsTab();
    fireEvent.change(screen.getByLabelText("From number"), {
      target: { value: "+15550199" },
    });

    expect(await savedTwilio(update)).toEqual({
      sid: "AC123",
      auth_token: MASK,
      from: "+15550199",
    });
  });

  it("sends a new token as typed", async () => {
    const { update, token } = await renderSmsTab();
    fireEvent.change(token, { target: { value: "new-token" } });

    expect(token.value).toBe("new-token");
    expect(await savedTwilio(update)).toMatchObject({
      auth_token: "new-token",
    });
  });

  it("still says a token is stored after typing and clearing", async () => {
    const { token } = await renderSmsTab();
    fireEvent.change(token, { target: { value: "new-token" } });
    fireEvent.change(token, { target: { value: "" } });

    expect(token.value).toBe("");
    expect(token.placeholder).toBe(MASK);
  });
});
