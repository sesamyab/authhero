import { describe, expect, it } from "vitest";
import { resolveTenantChain } from "../src/inheritance/chain";
import { mergeConfig } from "../src/inheritance/merge";
import { effectiveScope } from "../src/inheritance/scope";
import { mergeConnectionWithFallback } from "../src/middleware/settings-inheritance";
import { ConfigRows, emptyConfigRows } from "../src/inheritance/types";

const rows = (partial: Partial<ConfigRows>): ConfigRows => ({
  ...emptyConfigRows(),
  ...partial,
});

const google = (over: Record<string, unknown> = {}) =>
  ({
    id: "c",
    name: "google",
    strategy: "google-oauth2",
    options: {},
    ...over,
  }) as any;

describe("resolveTenantChain", () => {
  const tenants: Record<string, string | null> = {
    leaf: "mid",
    mid: "root",
    root: null,
    orphan: null,
    deep3: "deep2",
    deep2: "deep1",
    deep1: "deep0",
    deep0: null,
    a: "b",
    b: "a",
  };
  const getTenant = async (id: string) =>
    id in tenants ? { id, parent_tenant_id: tenants[id] } : null;

  it("follows parent_tenant_id, nearest first", async () => {
    expect(await resolveTenantChain({ tenantId: "leaf", getTenant })).toEqual([
      "mid",
      "root",
    ]);
  });

  it("falls back to the legacy control plane without a parent", async () => {
    expect(
      await resolveTenantChain({
        tenantId: "orphan",
        getTenant,
        legacyControlPlane: "cp",
      }),
    ).toEqual(["cp"]);
  });

  it("is empty when the tenant opts out", async () => {
    expect(await resolveTenantChain({ tenantId: "orphan", getTenant })).toEqual(
      [],
    );
  });

  it("prefers an explicit parent over the legacy control plane", async () => {
    expect(
      await resolveTenantChain({
        tenantId: "leaf",
        getTenant,
        legacyControlPlane: "cp",
      }),
    ).toEqual(["mid", "root"]);
  });

  it("rejects cycles and chains deeper than the limit", async () => {
    await expect(
      resolveTenantChain({ tenantId: "a", getTenant }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      resolveTenantChain({ tenantId: "deep3", getTenant }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("effectiveScope", () => {
  it("uses legacy semantics when scope is unset", () => {
    expect(effectiveScope("connection", {})).toBe("shared");
    expect(effectiveScope("resourceServer", {})).toBe("local");
    expect(effectiveScope("resourceServer", { is_system: true })).toBe(
      "shared",
    );
    expect(effectiveScope("hook", { metadata: { inheritable: true } })).toBe(
      "shared",
    );
    expect(effectiveScope("branding", {})).toBe("shared");
    expect(effectiveScope("theme", {})).toBe("shared");
    expect(effectiveScope("promptSettings", {})).toBe("local");
  });

  it("lets an explicit scope win", () => {
    expect(effectiveScope("connection", { scope: "local" })).toBe("local");
    expect(
      effectiveScope("resourceServer", { is_system: true, scope: "platform" }),
    ).toBe("platform");
  });
});

describe("mergeConfig", () => {
  it("lets the tenant win per option when override allows fields", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({
              options: { client_id: "cp", client_secret: "cp-secret" },
            }),
          ],
        }),
      ],
      rows({
        connections: [google({ id: "own", options: { client_id: "t" } })],
      }),
    );
    expect(merged.connections).toHaveLength(1);
    expect(merged.connections[0]).toMatchObject({
      id: "own",
      options: { client_id: "t", client_secret: "cp-secret" },
    });
  });

  it.each(["fields", "secrets", "none"] as const)(
    "never hands out directory access with override %s",
    (override) => {
      const parent = google({
        strategy: "google-apps",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        override,
        options: {
          client_id: "cp",
          client_secret: "cp-secret",
          domain: "parent.example",
          domain_aliases: ["alias.example"],
          enforced_domains: ["parent.example"],
          hrd_skip_plus_addresses: true,
          api_enable_users: true,
          admin_access_token: "cp-access",
          admin_refresh_token: "cp-refresh",
        },
      });
      const child = google({
        id: "own",
        strategy: "google-apps",
        options: { domain: "acme.example" },
      });
      const merged = [
        mergeConfig(
          [rows({ connections: [parent] })],
          rows({ connections: [child] }),
        ).connections[0]!.options,
        ...(override === "fields"
          ? [mergeConnectionWithFallback(child, [parent]).options]
          : []),
      ];
      for (const options of merged) {
        expect(options).toMatchObject({ client_secret: "cp-secret" });
        expect(JSON.stringify(options)).not.toMatch(
          /cp-access|cp-refresh|api_enable/,
        );
        if (override === "fields") {
          expect(options.domain).toBe("acme.example");
          expect(options.domain_aliases).toBeUndefined();
          expect(options.enforced_domains).toBeUndefined();
          expect(options.hrd_skip_plus_addresses).toBeUndefined();
        }
      }
    },
  );

  it("keeps the parent row when override is none", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({
              override: "none",
              options: { client_id: "cp", client_secret: "cp-secret" },
            }),
          ],
        }),
      ],
      rows({
        connections: [google({ id: "own", options: { client_id: "t" } })],
      }),
    );
    expect(merged.connections[0]!.options).toMatchObject({ client_id: "cp" });
  });

  it("lets a child supply only secrets when override is secrets", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({
              override: "secrets",
              options: { client_id: "cp", client_secret: "cp-secret" },
            }),
          ],
        }),
      ],
      rows({
        connections: [
          google({
            id: "own",
            options: { client_id: "t", client_secret: "own-secret" },
          }),
        ],
      }),
    );
    expect(merged.connections[0]!.options).toMatchObject({
      client_id: "cp",
      client_secret: "own-secret",
    });
  });

  it("applies nearest-wins across a two-level chain", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({ options: { client_id: "mid", extra: "mid" } }),
          ],
        }),
        rows({
          connections: [
            google({ options: { client_id: "root", other: "root" } }),
          ],
        }),
      ],
      rows({}),
    );
    expect(merged.connections[0]!.options).toMatchObject({
      client_id: "mid",
      extra: "mid",
      other: "root",
    });
  });

  it("does not expose local ancestor rows and flags platform rows", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({ scope: "local" }),
            google({ strategy: "github", scope: "platform" }),
          ],
        }),
      ],
      rows({}),
    );
    expect(merged.connections.map((c) => c.strategy)).toEqual(["github"]);
    expect(merged.hidden).toContain("connection:github:google");
  });

  it("adds hooks up and layers action secrets", () => {
    const merged = mergeConfig(
      [
        rows({
          hooks: [
            {
              hook_id: "h1",
              trigger_id: "post-user-login",
              metadata: { inheritable: true },
            } as any,
          ],
          actions: [
            {
              id: "a1",
              name: "enrich",
              code: "upstream",
              is_system: true,
              secrets: [
                { name: "A", value: "1" },
                { name: "B", value: "2" },
              ],
            } as any,
          ],
        }),
      ],
      rows({
        hooks: [{ hook_id: "h2", trigger_id: "post-user-login" } as any],
        actions: [
          {
            id: "a2",
            name: "enrich",
            code: "stub",
            inherit: true,
            secrets: [{ name: "B", value: "own" }],
          } as any,
        ],
      }),
    );
    expect(merged.hooks.map((h: any) => h.hook_id).sort()).toEqual([
      "h1",
      "h2",
    ]);
    expect(merged.actions).toHaveLength(1);
    expect(merged.actions[0]).toMatchObject({ id: "a2", code: "upstream" });
    expect(
      Object.fromEntries(
        merged.actions[0]!.secrets!.map((s) => [s.name, s.value]),
      ),
    ).toEqual({ A: "1", B: "own" });
  });

  it("falls back to the nearest shared singleton", () => {
    const merged = mergeConfig(
      [
        rows({
          emailProvider: { name: "mailgun", credentials: {} } as any,
        }),
      ],
      rows({}),
    );
    expect(merged.emailProvider).toMatchObject({ name: "mailgun" });
  });

  it("merges branding field by field and takes the theme as a row", () => {
    const merged = mergeConfig(
      [
        rows({
          branding: { colors: { primary: "#111111" }, logo_url: "mid.svg" },
        }),
        rows({
          branding: {
            colors: { primary: "#000000" },
            logo_url: "root.svg",
            favicon_url: "root.ico",
          },
          theme: {
            themeId: "default",
            colors: { primary_button: "#000000", body_text: "#333333" },
          } as any,
        }),
      ],
      rows({
        branding: { logo_url: "own.svg" },
        theme: { colors: { primary_button: "#ff0000" } } as any,
      }),
    );
    expect(merged.branding).toEqual({
      colors: { primary: "#111111" },
      logo_url: "own.svg",
      favicon_url: "root.ico",
    });
    expect(merged.theme).toEqual({ colors: { primary_button: "#ff0000" } });
  });

  it("keeps the theme of a layer whose branding is local", () => {
    const merged = mergeConfig(
      [
        rows({
          branding: { logo_url: "root.svg", scope: "local" },
          theme: {
            themeId: "default",
            colors: { primary_button: "#000" },
          } as any,
        }),
      ],
      rows({}),
    );
    expect(merged.branding).toBeNull();
    expect(merged.theme).toBeNull();
  });

  it("writes the tenant's own branding over an inherited theme", () => {
    const merged = mergeConfig(
      [
        rows({
          theme: {
            themeId: "default",
            colors: { primary_button: "#000000", body_text: "#333333" },
            widget: { logo_url: "root.svg" },
          } as any,
        }),
      ],
      rows({ branding: { logo_url: "own.svg" } }),
    );
    expect(merged.theme).toMatchObject({
      colors: { primary_button: "#000000", body_text: "#333333" },
      widget: { logo_url: "own.svg" },
    });
  });

  it("leaves the ancestors' legal links and publishing fields out", () => {
    const merged = mergeConfig(
      [
        rows({
          branding: {
            logo_url: "root.svg",
            terms_url: "https://root/terms",
            privacy_url: "https://root/privacy",
            scope: "shared",
          },
        }),
      ],
      rows({}),
    );
    expect(merged.branding).toEqual({ logo_url: "root.svg" });
  });

  it("keeps the lock of a locked ancestor for the sync", () => {
    const merged = mergeConfig(
      [
        rows({
          branding: {
            logo_url: "root.svg",
            terms_url: "https://root/terms",
            scope: "shared",
            override: "none",
          },
        }),
      ],
      rows({ branding: { logo_url: "own.svg", terms_url: "https://own" } }),
    );
    expect(merged.branding).toEqual({
      logo_url: "root.svg",
      override: "none",
    });
  });

  it("keeps the lock of an enforcing ancestor for the sync", () => {
    const merged = mergeConfig(
      [rows({ branding: { logo_url: "root.svg", enforce: true } })],
      rows({}),
    );
    expect(merged.branding).toEqual({ logo_url: "root.svg", enforce: true });
  });

  it("keeps the parent's branding when its override is none", () => {
    const merged = mergeConfig(
      [rows({ branding: { logo_url: "root.svg", override: "none" } })],
      rows({ branding: { logo_url: "own.svg" } }),
    );
    expect(merged.branding?.logo_url).toBe("root.svg");
  });

  it("keeps every own connection, even with the same strategy", () => {
    const merged = mergeConfig(
      [
        rows({
          connections: [
            google({ name: "google", options: { client_id: "cp" } }),
          ],
        }),
      ],
      rows({
        connections: [
          google({ id: "a", name: "google-a", options: { x: "a" } }),
          google({ id: "b", name: "google-b", options: { x: "b" } }),
        ],
      }),
    );
    expect(merged.connections.map((c) => c.name).sort()).toEqual([
      "google-a",
      "google-b",
    ]);
    expect(merged.connections.every((c) => c.options!.client_id === "cp")).toBe(
      true,
    );
  });

  it("adds ancestor connections whose strategy the tenant does not own", () => {
    const merged = mergeConfig(
      [rows({ connections: [google({ strategy: "github", name: "github" })] })],
      rows({ connections: [google({ id: "own" })] }),
    );
    expect(merged.connections.map((c) => c.strategy).sort()).toEqual([
      "github",
      "google-oauth2",
    ]);
  });
});
