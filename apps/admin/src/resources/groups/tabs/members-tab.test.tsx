import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  CoreAdminContext,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { MembersTab } from "./members-tab";

const MEMBERS_PATH = "groups/g1/members";

function memberIds(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `auth0|u${String(i).padStart(2, "0")}`,
    member_type: "user",
  }));
}

describe("group MembersTab", () => {
  it("stays on a page that exists after the last page empties", async () => {
    let members = memberIds(26);
    const getList = vi.fn((resource: string) =>
      resource === MEMBERS_PATH
        ? Promise.resolve({ data: members, total: members.length })
        : Promise.resolve({ data: [], total: 0 }),
    );
    const deleteFn = vi.fn((_resource: string, params: { id: string }) => {
      members = members.filter((m) => m.id !== params.id);
      return Promise.resolve({ data: { id: params.id } });
    });
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this tab makes
      getList,
      // @ts-expect-error the mock returns one concrete record
      getOne: (_resource: string, { id }: { id: string }) =>
        Promise.resolve({ data: { id, email: `${id}@example.com` } }),
      // @ts-expect-error the mock returns one concrete record
      delete: deleteFn,
    });

    render(
      <TestMemoryRouter initialEntries={["/groups/g1"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <RecordContextProvider
            value={{ id: "g1", name: "Group", type: "tenant" }}
          >
            <MembersTab />
          </RecordContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );
    expect(await screen.findByText("Page 1 of 2")).toBeTruthy();

    // Page 2 holds only the 26th member; remove it.
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("auth0|u25")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteFn).toHaveBeenCalledTimes(1));

    // The tab falls back to the one remaining page instead of an empty one.
    expect(await screen.findByText("25 members")).toBeTruthy();
    expect(await screen.findByText("auth0|u00")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Remove member" }),
    ).toHaveLength(25);
  });
  it("lists only user members; child groups live on the Nesting tab", async () => {
    const dataProvider = testDataProvider({
      // @ts-expect-error partial provider for the calls this tab makes
      getList: (resource: string) =>
        resource === MEMBERS_PATH
          ? Promise.resolve({
              data: [
                { id: "auth0|u1", member_type: "user" },
                { id: "grp_child", member_type: "group" },
              ],
              total: 2,
            })
          : Promise.resolve({ data: [], total: 0 }),
      // @ts-expect-error the mock returns one concrete record
      getOne: (_resource: string, { id }: { id: string }) =>
        Promise.resolve({ data: { id, email: `${id}@example.com` } }),
    });

    render(
      <TestMemoryRouter initialEntries={["/groups/g1"]}>
        <CoreAdminContext dataProvider={dataProvider}>
          <RecordContextProvider
            value={{ id: "g1", name: "Group", type: "tenant" }}
          >
            <MembersTab />
          </RecordContextProvider>
        </CoreAdminContext>
      </TestMemoryRouter>,
    );

    expect(await screen.findByText("auth0|u1")).toBeTruthy();
    expect(screen.queryByText("grp_child")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Remove member" }),
    ).toHaveLength(1);
  });
});
