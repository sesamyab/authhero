import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  CoreAdminContext,
  ResourceContextProvider,
  TestMemoryRouter,
  testDataProvider,
} from "ra-core";
import { Route, Routes, useParams } from "react-router-dom";
import { authProviderWith, installDomPolyfills } from "@/test/helpers";
import { TenantsList, onboardingTenant } from "./list";

// The vendored admin-kit pieces import `react-router`, which vitest resolves to
// a second router instance with no router in context. Point them at the one
// the test router provides.
vi.mock("react-router", async () => await import("react-router-dom"));
// The real button reads the resource definition, which only <Admin> registers.
vi.mock("@/components/admin/create-button", () => ({
  CreateButton: () => <a href="/tenants/create">Create</a>,
}));

afterEach(cleanup);

beforeAll(installDomPolyfills);

function SetupStub() {
  const { tenantId } = useParams();
  return <p>Setup page for {tenantId}</p>;
}

function renderList({
  tenants = [],
  permissions,
  url = "/tenants",
  creationLimit = null,
  listError,
  identity,
}: {
  /** What getIdentity answers; none means the provider has no getIdentity. */
  identity?: Record<string, unknown>;
  /** The tenants request fails with this. */
  listError?: Error;
  tenants?: {
    id: string;
    friendly_name?: string;
    provisioning_state?: "pending" | "ready" | "failed";
  }[];
  /** "pending" never answers, to see what shows while the token is read. */
  permissions: string[] | null | "pending";
  url?: string;
  /** What the creation-limit endpoint answers; `null` is no answer. */
  creationLimit?: unknown;
}) {
  const getOne = vi.fn(() =>
    Promise.reject(Object.assign(new Error("Forbidden"), { statusCode: 403 })),
  );
  const getTenantCreationLimit = vi.fn(() => Promise.resolve(creationLimit));
  const dataProvider = testDataProvider({
    getList: vi.fn((_resource: string, params: { filter?: { q?: string } }) => {
      if (listError) return Promise.reject(listError);
      const q = params.filter?.q;
      const data = q ? tenants.filter((t) => t.id.includes(q)) : tenants;
      return Promise.resolve({ data, total: data.length });
    }) as never,
    getOne: getOne as never,
    getTenantCreationLimit,
  });
  render(
    <TestMemoryRouter initialEntries={[url]}>
      <CoreAdminContext
        dataProvider={dataProvider}
        authProvider={authProviderWith(permissions, identity)}
      >
        <ResourceContextProvider value="tenants">
          <Routes>
            <Route path="/tenants" element={<TenantsList />} />
            <Route path="/tenants/:tenantId/setup" element={<SetupStub />} />
          </Routes>
        </ResourceContextProvider>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  return { getOne, getTenantCreationLimit };
}

describe("TenantsList empty state", () => {
  it("offers to create the first tenant to a user with create:tenants", async () => {
    renderList({ permissions: ["create:tenants"] });
    expect(
      await screen.findByRole("link", { name: /Create your first tenant/ }),
    ).toBeTruthy();
    expect(screen.getByText("Welcome to AuthHero")).toBeTruthy();
  });

  it("says a failed load failed, not that there are no tenants", async () => {
    renderList({
      permissions: ["create:tenants"],
      listError: new Error("Service unavailable"),
    });
    await screen.findByText("Your tenants could not be loaded");
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(screen.queryByText(/Welcome to|Nothing here yet/)).toBeNull();
  });

  it("explains who can give access to a user without create:tenants", async () => {
    renderList({ permissions: [] });
    await screen.findByText(/Ask an admin of your organization/);
    expect(
      screen.queryByRole("link", { name: /Create your first tenant/ }),
    ).toBeNull();
  });

  it("asks a user without create:tenants to verify an unverified email", async () => {
    renderList({
      permissions: [],
      identity: { email: "new@example.com", emailVerified: false },
    });
    await screen.findByText("Verify your email");
    expect(screen.getByText("new@example.com")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /I've verified my email/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/Ask an admin/)).toBeNull();
  });

  it("tells a verified user without create:tenants to ask an admin", async () => {
    renderList({
      permissions: [],
      identity: { email: "new@example.com", emailVerified: true },
    });
    await screen.findByText(/Ask an admin of your organization/);
    expect(screen.queryByText("Verify your email")).toBeNull();
  });

  it("offers to create a tenant even if the identity says unverified", async () => {
    renderList({
      permissions: ["create:tenants"],
      identity: { emailVerified: false },
    });
    await screen.findByRole("link", { name: /Create your first tenant/ });
    expect(screen.queryByText("Verify your email")).toBeNull();
  });

  it("shows neither the list nor the empty state until it knows which", async () => {
    renderList({ permissions: "pending" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/No tenants yet|Welcome to/)).toBeNull();
    expect(screen.queryByText("Columns")).toBeNull();
    expect(screen.queryByText(/No results/)).toBeNull();
  });

  it("does not ask for the settings without read:tenants", async () => {
    const { getOne } = renderList({ permissions: [] });
    await screen.findByText(/No tenants yet/);
    expect(getOne).not.toHaveBeenCalled();
  });

  it("keeps the list when a search matches nothing", async () => {
    renderList({
      tenants: [{ id: "acme", friendly_name: "Acme" }],
      permissions: ["create:tenants"],
      url: `/tenants?filter=${encodeURIComponent(JSON.stringify({ q: "zzz" }))}`,
    });
    // The table's "no matches" state, so the list has rendered.
    expect(await screen.findByText("No matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
    expect(screen.queryByText(/No tenants yet|Welcome to/)).toBeNull();
  });
});

describe("TenantsList actions", () => {
  it("hides Create and Rollouts from a user without the permissions", async () => {
    renderList({
      tenants: [{ id: "acme", friendly_name: "Acme" }],
      permissions: ["read:tenants"],
    });
    await screen.findByText("Acme");
    expect(screen.queryByRole("link", { name: /Create/ })).toBeNull();
    // The settings answer 403, which means no children to roll out to.
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /Rollouts/ })).toBeNull(),
    );
  });

  it("shows Create to a user with create:tenants", async () => {
    renderList({
      tenants: [{ id: "acme", friendly_name: "Acme" }],
      permissions: ["create:tenants", "read:tenants"],
    });
    await screen.findByText("Acme");
    expect(await screen.findByRole("link", { name: /Create/ })).toBeTruthy();
  });

  it("shows everything for a pasted token", async () => {
    renderList({
      tenants: [{ id: "acme", friendly_name: "Acme" }],
      permissions: null,
    });
    await screen.findByText("Acme");
    expect(await screen.findByRole("link", { name: /Create/ })).toBeTruthy();
  });
});

describe("TenantsList creation limit", () => {
  const capped = {
    key: "tenants_per_user",
    used: 1,
    limit: 3,
    source: "default",
  };

  it("shows how many tenants a user with create:tenants has used", async () => {
    renderList({
      tenants: [{ id: "a", friendly_name: "A" }],
      permissions: ["create:tenants", "read:tenants"],
      creationLimit: capped,
    });
    expect(await screen.findByText("1 of 3 tenants used")).toBeTruthy();
  });

  it("does not ask for the limit without create:tenants", async () => {
    const { getTenantCreationLimit } = renderList({
      tenants: [{ id: "a", friendly_name: "A" }],
      permissions: ["read:tenants"],
      creationLimit: capped,
    });
    await screen.findByText("A");
    expect(getTenantCreationLimit).not.toHaveBeenCalled();
    expect(screen.queryByText(/tenants used/)).toBeNull();
  });
});

describe("TenantsList while onboarding", () => {
  it("takes a user whose only tenant is being set up to its setup page", async () => {
    renderList({
      tenants: [
        { id: "acme", friendly_name: "Acme", provisioning_state: "pending" },
      ],
      permissions: ["create:tenants"],
    });
    expect(await screen.findByText("Setup page for acme")).toBeTruthy();
  });

  it("keeps a failed tenant reachable in the list", async () => {
    renderList({
      tenants: [
        { id: "acme", friendly_name: "Acme", provisioning_state: "failed" },
        { id: "beta", friendly_name: "Beta", provisioning_state: "pending" },
      ],
      permissions: ["create:tenants"],
    });
    expect(await screen.findByText("Acme")).toBeTruthy();
    expect(screen.queryByText(/Setup page/)).toBeNull();
  });
});

describe("onboardingTenant", () => {
  it("is the only tenant while it is being set up", () => {
    expect(
      onboardingTenant([{ id: "a", provisioning_state: "pending" }], 1)?.id,
    ).toBe("a");
  });

  it("leaves a failed tenant, or more than one, to the list", () => {
    expect(
      onboardingTenant([{ id: "a", provisioning_state: "failed" }], 1),
    ).toBeUndefined();
    expect(
      onboardingTenant(
        [
          { id: "a", provisioning_state: "failed" },
          { id: "b", provisioning_state: "pending" },
        ],
        2,
      ),
    ).toBeUndefined();
  });
});
