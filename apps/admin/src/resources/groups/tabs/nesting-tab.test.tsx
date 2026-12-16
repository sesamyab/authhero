import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  CoreAdminContext,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
  useNotificationContext,
} from "ra-core";
import { FormProvider, useForm } from "react-hook-form";
import { useEffect } from "react";
import { NestingTab } from "./nesting-tab";

/** The edit form around the tab, with an unsaved description change. */
function DirtyForm({ children }: { children: React.ReactNode }) {
  const form = useForm({ defaultValues: { description: "" } });
  useEffect(() => {
    form.setValue("description", "edited", { shouldDirty: true });
  }, [form]);
  return <FormProvider {...form}>{children}</FormProvider>;
}

/**
 * An edit form whose `isDirty` is true with no dirty field, as react-hook-form
 * leaves it when a field the record lacks keeps the whole-form comparison
 * apart after an edit was undone or saved (see FormToolbar).
 */
function StaleDirtyForm({ children }: { children: React.ReactNode }) {
  const form = useForm<{ name: string }>({
    defaultValues: { name: "Platform" },
  });
  return (
    <FormProvider
      {...form}
      formState={{
        ...form.formState,
        isDirty: true,
        dirtyFields: { name: false },
      }}
    >
      {children}
    </FormProvider>
  );
}

/** The notifications ra-core holds, as text. */
function Notifications() {
  const { notifications } = useNotificationContext();
  return (
    <ul>
      {notifications.map((n, i) => (
        <li key={i}>{String(n.message)}</li>
      ))}
    </ul>
  );
}

const GROUPS: Record<string, { id: string; name: string; type: string }> = {
  parent: { id: "parent", name: "Engineering", type: "tenant" },
  childA: { id: "childA", name: "Backend", type: "tenant" },
  childB: { id: "childB", name: "Okta Eng", type: "connection" },
};

function renderTab(
  record: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
  { dirty = false, stale = false }: { dirty?: boolean; stale?: boolean } = {},
) {
  const getList = vi.fn((resource: string) =>
    resource === "groups/g1/members"
      ? Promise.resolve({
          data: [
            { id: "auth0|u1", member_type: "user" },
            { id: "childB", member_type: "group" },
            { id: "childA", member_type: "group" },
          ],
          total: 3,
        })
      : Promise.resolve({ data: [], total: 0 }),
  );
  const getOne = vi.fn((_resource: string, { id }: { id: string }) =>
    Promise.resolve({ data: GROUPS[id] }),
  );
  const update = vi.fn(() => Promise.resolve({ data: record }));
  const deleteFn = vi.fn((_resource: string, params: { id: string }) =>
    Promise.resolve({ data: { id: params.id } }),
  );
  const dataProvider = testDataProvider({
    // @ts-expect-error partial provider for the calls this tab makes
    getList,
    // @ts-expect-error the mock returns one concrete record
    getOne,
    // @ts-expect-error the mock returns one concrete record
    update,
    // @ts-expect-error the mock returns one concrete record
    delete: deleteFn,
    ...overrides,
  });

  render(
    <TestMemoryRouter initialEntries={["/groups/g1"]}>
      <CoreAdminContext dataProvider={dataProvider}>
        <RecordContextProvider value={record}>
          {dirty ? (
            <DirtyForm>
              <NestingTab />
            </DirtyForm>
          ) : stale ? (
            <StaleDirtyForm>
              <NestingTab />
            </StaleDirtyForm>
          ) : (
            <NestingTab />
          )}
          <Notifications />
        </RecordContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return { getList, getOne, update, deleteFn };
}

describe("group NestingTab", () => {
  it("shows the parent and only the group members as child groups", async () => {
    const { getOne } = renderTab({
      id: "g1",
      name: "Platform",
      type: "tenant",
      parent_id: "parent",
    });

    expect(await screen.findByText("Engineering")).toBeTruthy();
    // Sorted by name; the user member is not a child group.
    const removeButtons = await screen.findAllByRole("button", {
      name: /from this group$/,
    });
    expect(removeButtons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Remove Backend from this group",
      "Remove Okta Eng from this group",
    ]);
    expect(getOne).not.toHaveBeenCalledWith("groups", { id: "auth0|u1" });
  });

  it("moves the group to the top level by clearing parent_id", async () => {
    const record = {
      id: "g1",
      name: "Platform",
      type: "tenant",
      parent_id: "parent",
    };
    const { update } = renderTab(record);

    fireEvent.click(
      await screen.findByRole("button", { name: "Move to the top level" }),
    );
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith("groups", {
      id: "g1",
      data: { parent_id: null },
      previousData: record,
    });
  });

  it("removes a child group through the members endpoint", async () => {
    const { deleteFn } = renderTab({
      id: "g1",
      name: "Platform",
      type: "tenant",
      parent_id: null,
    });

    expect(await screen.findByText("None (top level)")).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Remove Backend from this group",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteFn).toHaveBeenCalledTimes(1));
    expect(deleteFn).toHaveBeenCalledWith("groups/g1/members", {
      id: "childA",
      previousData: { id: "childA" },
    });
  });

  it("hides the child groups section for groups that cannot contain groups", async () => {
    const { getList } = renderTab({
      id: "g1",
      name: "Okta Eng",
      type: "connection",
      parent_id: null,
    });

    expect(await screen.findByText("None (top level)")).toBeTruthy();
    expect(screen.queryByText("Child groups")).toBeNull();
    expect(getList).not.toHaveBeenCalled();
  });

  it("does not move the group while the edit form has unsaved changes", async () => {
    const { update } = renderTab(
      { id: "g1", name: "Platform", type: "tenant", parent_id: "parent" },
      {},
      { dirty: true },
    );

    expect(
      await screen.findByText(
        "Save or discard your changes to this group before moving it.",
      ),
    ).toBeTruthy();
    const moveTop = screen.getByRole("button", {
      name: "Move to the top level",
    });
    const change = screen.getByRole("button", { name: "Change parent" });
    expect(moveTop.hasAttribute("disabled")).toBe(true);
    expect(change.hasAttribute("disabled")).toBe(true);
    fireEvent.click(moveTop);
    expect(update).not.toHaveBeenCalled();
  });

  it("lets the group move when isDirty is set but no field is dirty", async () => {
    const { update } = renderTab(
      { id: "g1", name: "Platform", type: "tenant", parent_id: "parent" },
      {},
      { stale: true },
    );

    const moveTop = await screen.findByRole("button", {
      name: "Move to the top level",
    });
    expect(moveTop.hasAttribute("disabled")).toBe(false);
    expect(
      screen.queryByText(
        "Save or discard your changes to this group before moving it.",
      ),
    ).toBeNull();
    fireEvent.click(moveTop);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  });

  it("reloads the child groups after a failed multi-add", async () => {
    let memberReads = 0;
    const getList = vi.fn((resource: string) => {
      if (resource === "groups/g1/members") {
        memberReads++;
        return Promise.resolve({
          data:
            memberReads === 1 ? [] : [{ id: "childA", member_type: "group" }],
          total: memberReads === 1 ? 0 : 1,
        });
      }
      return Promise.resolve({
        data: [
          GROUPS.childA,
          { id: "childC", name: "Frontend", type: "tenant" },
        ],
        total: 2,
      });
    });
    const create = vi.fn(() =>
      Promise.reject(new Error("childC is already nested in another group.")),
    );
    renderTab(
      { id: "g1", name: "Platform", type: "tenant", parent_id: null },
      { getList, create },
    );

    expect(await screen.findByText("No child groups")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add child groups/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Search" }));
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const box of boxes) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith("groups/g1/members", {
      data: { members: ["childA", "childC"] },
    });
    // The first group went in before the failure: the reload shows it.
    expect(
      await screen.findByRole("button", {
        name: "Remove Backend from this group",
      }),
    ).toBeTruthy();
    expect(memberReads).toBe(2);
    expect(
      await screen.findByText(
        "childC is already nested in another group. Some of the groups may have been added; the list shows the current child groups.",
      ),
    ).toBeTruthy();
  });

  it("does not call the list current when the reload after a failed add fails", async () => {
    let memberReads = 0;
    const getList = vi.fn((resource: string) => {
      if (resource === "groups/g1/members") {
        memberReads++;
        if (memberReads > 1) return Promise.reject(new Error("offline"));
        return Promise.resolve({
          data:
            memberReads === 1 ? [] : [{ id: "childA", member_type: "group" }],
          total: memberReads === 1 ? 0 : 1,
        });
      }
      return Promise.resolve({
        data: [
          GROUPS.childA,
          { id: "childC", name: "Frontend", type: "tenant" },
        ],
        total: 2,
      });
    });
    const create = vi.fn(() =>
      Promise.reject(new Error("childC is already nested in another group.")),
    );
    renderTab(
      { id: "g1", name: "Platform", type: "tenant", parent_id: null },
      { getList, create },
    );

    expect(await screen.findByText("No child groups")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add child groups/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Search" }));
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const box of boxes) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith("groups/g1/members", {
      data: { members: ["childA", "childC"] },
    });
    await waitFor(() => expect(memberReads).toBe(2));
    expect(
      await screen.findByText(
        "childC is already nested in another group. Some of the groups may have been added; reload the page to see the current child groups.",
      ),
    ).toBeTruthy();
  });
});
