import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CoreAdminContext, TestMemoryRouter, testDataProvider } from "ra-core";
import { Route, Routes } from "react-router-dom";
import { EffectiveAccessTab, depthLabel } from "./effective-access-tab";

const ROLES = [
  {
    id: "rol_admin",
    name: "Admin",
    sources: [
      { type: "direct" },
      { type: "group", group_id: "grp_eng", depth: 1 },
    ],
  },
];

const PERMISSIONS = [
  {
    id: "https://api read:things",
    resource_server_identifier: "https://api",
    permission_name: "read:things",
    sources: [
      { type: "direct" },
      {
        type: "role",
        role_id: "rol_admin",
        group_id: "grp_eng",
        depth: 1,
      },
    ],
  },
];

function renderTab() {
  const getList = vi.fn((resource: string) => {
    if (resource === "users/auth0%7Cu1/effective-roles") {
      return Promise.resolve({ data: ROLES, total: ROLES.length });
    }
    if (resource === "users/auth0%7Cu1/effective-permissions") {
      return Promise.resolve({ data: PERMISSIONS, total: PERMISSIONS.length });
    }
    if (resource === "resource-servers") {
      return Promise.resolve({
        data: [{ id: "rs1", identifier: "https://api", name: "Things API" }],
        total: 1,
      });
    }
    return Promise.resolve({ data: [], total: 0 });
  });
  const getOne = vi.fn((_resource: string, { id }: { id: string }) =>
    Promise.resolve({ data: { id, name: "Engineering" } }),
  );
  const dataProvider = testDataProvider({
    // @ts-expect-error partial provider for the calls this tab makes
    getList,
    // @ts-expect-error the mock returns one concrete record
    getOne,
  });

  render(
    <TestMemoryRouter initialEntries={["/users/auth0|u1"]}>
      <CoreAdminContext dataProvider={dataProvider}>
        <Routes>
          <Route path="/users/:id" element={<EffectiveAccessTab />} />
        </Routes>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return { getList, getOne };
}

describe("user EffectiveAccessTab", () => {
  it("lists effective roles and permissions with where each comes from", async () => {
    const { getList, getOne } = renderTab();

    expect(await screen.findByText("read:things")).toBeTruthy();
    expect(await screen.findByText("Things API")).toBeTruthy();
    // The group is named once, however many sources mention it.
    await waitFor(() =>
      expect(screen.getAllByText("Engineering")).toHaveLength(2),
    );
    expect(getOne).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Direct")).toHaveLength(2);
    expect(screen.getAllByText(/1 level up/)).toHaveLength(2);
    // The role name comes from the effective roles list: once in the roles
    // table, once in the permission's source.
    expect(screen.getAllByText("Admin")).toHaveLength(2);

    // The pickers read every API and organization, past the first page.
    for (const resource of ["resource-servers", "organizations"]) {
      expect(getList).toHaveBeenCalledWith(
        resource,
        expect.objectContaining({ meta: { allRows: true } }),
      );
    }

    // No organization is picked: only tenant-level assignments are asked for.
    for (const path of ["effective-permissions", "effective-roles"]) {
      expect(getList).toHaveBeenCalledWith(
        `users/auth0%7Cu1/${path}`,
        expect.objectContaining({ filter: {} }),
      );
    }
  });

  it("describes grants, not the contents of a token", async () => {
    renderTab();
    expect(
      await screen.findByText(
        /^These are grants, not the contents of a token\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/a token for this user would carry/)).toBeNull();
  });

  it("labels group depth", () => {
    expect(depthLabel(undefined)).toBe("member");
    expect(depthLabel(0)).toBe("member");
    expect(depthLabel(1)).toBe("1 level up");
    expect(depthLabel(3)).toBe("3 levels up");
  });
});
