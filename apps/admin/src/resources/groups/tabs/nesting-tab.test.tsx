import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  CoreAdminContext,
  RecordContextProvider,
  TestMemoryRouter,
  testDataProvider,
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

const GROUPS: Record<string, { id: string; name: string; type: string }> = {
  parent: { id: "parent", name: "Engineering", type: "tenant" },
  childA: { id: "childA", name: "Backend", type: "tenant" },
  childB: { id: "childB", name: "Okta Eng", type: "connection" },
};

function renderTab(
  record: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
  { dirty = false }: { dirty?: boolean } = {},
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
          ) : (
            <NestingTab />
          )}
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
});
