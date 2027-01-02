import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  exists,
  makeTempDir,
  packageRoot,
  readFile,
  readJson,
  runCli,
  scaffold,
  type ScaffoldResult,
} from "./helpers";

// One scaffold per template / flag combination, created once and inspected by
// many tests below.
const cases = {
  local: ["--template", "local"],
  "local-workspace-multi": [
    "--template",
    "local",
    "--workspace",
    "--multi-tenant",
  ],
  "local-conformance": [
    "--template",
    "local",
    "--conformance",
    "--conformance-alias",
    "my-alias",
  ],
  cloudflare: ["--template", "cloudflare"],
  "cloudflare-ci": ["--template", "cloudflare", "--github-ci"],
  "wfp-dispatcher": ["--template", "cloudflare-wfp-dispatcher"],
  "wfp-tenant": ["--template", "cloudflare-wfp-tenant"],
  "control-plane": ["--template", "cloudflare-control-plane"],
  "aws-sst": ["--template", "aws-sst"],
  proxy: ["--template", "proxy"],
} as const;

type CaseName = keyof typeof cases;

let tempRoot: string;
const projects = {} as Record<CaseName, ScaffoldResult>;

beforeAll(async () => {
  tempRoot = makeTempDir();
  await Promise.all(
    (Object.keys(cases) as CaseName[]).map(async (name) => {
      projects[name] = await scaffold(name, [...cases[name]], tempRoot);
    }),
  );
}, 120_000);

afterAll(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

function expectValidEncryptionKey(content: string, varName: string) {
  const match = content.match(new RegExp(`^${varName}=(.+)$`, "m"));
  expect(match, `${varName} should be present`).toBeTruthy();
  const key = Buffer.from(match![1]!, "base64");
  expect(key.length, `${varName} should be a base64 32-byte key`).toBe(32);
}

describe("scaffolding succeeds for every template", () => {
  it.each(Object.keys(cases) as CaseName[])("%s exits 0", (name) => {
    const { exitCode, stderr } = projects[name];
    expect(exitCode, stderr).toBe(0);
  });

  it.each(Object.keys(cases) as CaseName[])(
    "%s writes a valid package.json",
    (name) => {
      const pkg = readJson(
        path.join(projects[name].projectPath, "package.json"),
      );
      expect(pkg.name).toBe(name);
      expect(pkg.scripts.dev).toBeTruthy();
    },
  );
});

describe("allowed origins and callbacks", () => {
  it.each(Object.keys(cases) as CaseName[])(
    "%s does not trust an authhero.net host",
    (name) => {
      const { projectPath } = projects[name];
      const files = fs
        .readdirSync(path.join(projectPath, "src"), { recursive: true })
        .map(String)
        .filter((file) => file.endsWith(".ts"));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(readFile(projectPath, `src/${file}`), file).not.toMatch(
          /https:\/\/(manage|local)\.authhero\.net/,
        );
      }
    },
  );
});

describe("local template", () => {
  it("creates the expected files", () => {
    const { projectPath } = projects.local;
    for (const file of [
      "package.json",
      "tsconfig.json",
      ".env",
      "src/index.ts",
      "src/app.ts",
      "src/seed.ts",
      "src/migrate.ts",
      "scripts/generate-encryption-key.mjs",
      "scripts/decrypt-field.mjs",
    ]) {
      expect(exists(projectPath, file), `${file} should exist`).toBe(true);
    }
  });

  it("depends on the drizzle adapter with published versions by default", () => {
    const pkg = readJson(path.join(projects.local.projectPath, "package.json"));
    expect(pkg.dependencies["@authhero/drizzle"]).toBe("latest");
    expect(pkg.dependencies["@authhero/kysely-adapter"]).toBeUndefined();
    expect(pkg.dependencies.authhero).toBe("latest");
    expect(pkg.dependencies["better-sqlite3"]).toBeTruthy();
    expect(pkg.dependencies["drizzle-orm"]).toBeTruthy();
  });

  it("enables the admin UI by default in non-interactive mode", () => {
    const pkg = readJson(path.join(projects.local.projectPath, "package.json"));
    expect(pkg.dependencies["@authhero/admin"]).toBeTruthy();
    expect(readFile(projects.local.projectPath, "src/app.ts")).toContain(
      "adminHandler",
    );
  });

  it("generates a .env with a valid at-rest encryption key", () => {
    expectValidEncryptionKey(
      readFile(projects.local.projectPath, ".env"),
      "ENCRYPTION_KEY",
    );
  });

  it("syncs the Management API after the migrations", () => {
    const migrate = readFile(projects.local.projectPath, "src/migrate.ts");
    expect(migrate.indexOf("syncManagementApi(adapters")).toBeGreaterThan(
      migrate.indexOf("migrate(db, { migrationsFolder })"),
    );
  });

  it("generates a single-tenant app and seed", () => {
    const { projectPath } = projects.local;
    const app = readFile(projectPath, "src/app.ts");
    expect(app).toContain("init(");
    expect(app).not.toContain("initMultiTenant");
    const seed = readFile(projectPath, "src/seed.ts");
    expect(seed).toContain(`tenantId: "main"`);
    expect(seed).toContain("isControlPlane: false");
  });
});

describe("local template with --workspace --multi-tenant", () => {
  it("uses workspace:* for all @authhero packages", () => {
    const pkg = readJson(
      path.join(projects["local-workspace-multi"].projectPath, "package.json"),
    );
    expect(pkg.dependencies.authhero).toBe("workspace:*");
    for (const [dep, version] of Object.entries(pkg.dependencies)) {
      if (dep.startsWith("@authhero/")) {
        expect(version, dep).toBe("workspace:*");
      }
    }
  });

  it("wires up multi-tenancy", () => {
    const { projectPath } = projects["local-workspace-multi"];
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.dependencies["@authhero/multi-tenancy"]).toBeTruthy();
    const app = readFile(projectPath, "src/app.ts");
    expect(app).toContain("initMultiTenant");
    expect(app).toContain("control_plane");
    const seed = readFile(projectPath, "src/seed.ts");
    expect(seed).toContain(`tenantId: "control_plane"`);
    expect(seed).toContain("isControlPlane: true");
  });
});

describe("local template with --conformance", () => {
  it("writes a conformance-config.json with the alias", () => {
    const { projectPath } = projects["local-conformance"];
    const config = readJson(path.join(projectPath, "conformance-config.json"));
    expect(config.alias).toBe("my-alias");
    expect(config.client.client_id).toBe("conformance-test");
  });

  it("seeds conformance clients and adds bcryptjs", () => {
    const { projectPath } = projects["local-conformance"];
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.dependencies.bcryptjs).toBeTruthy();
    const seed = readFile(projectPath, "src/seed.ts");
    expect(seed).toContain("conformance-test");
    expect(seed).toContain("/test/a/my-alias/callback");
  });
});

describe("cloudflare template", () => {
  it("creates wrangler + dev vars files", () => {
    const { projectPath } = projects.cloudflare;
    for (const file of [
      "wrangler.toml",
      "wrangler.local.toml",
      ".dev.vars",
      "drizzle.config.ts",
      "copy-assets.js",
      "seed-helper.js",
      "src/index.ts",
      "src/app.ts",
      "src/seed.ts",
    ]) {
      expect(exists(projectPath, file), `${file} should exist`).toBe(true);
    }
  });

  it("adds a generated ENCRYPTION_KEY to .dev.vars", () => {
    const devVars = readFile(projects.cloudflare.projectPath, ".dev.vars");
    expectValidEncryptionKey(devVars, "ENCRYPTION_KEY");
    expect(devVars).not.toContain("CONTROL_PLANE_ENCRYPTION_KEY");
  });

  it("can sync the Management API without running the seed", () => {
    const { projectPath } = projects.cloudflare;
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.scripts["sync:remote"]).toBe(
      "node seed-helper.js '' '' remote sync",
    );
    const worker = readFile(projectPath, "src/seed.ts");
    const sync = worker.indexOf('url.pathname === "/sync"');
    expect(sync).toBeGreaterThan(-1);
    expect(sync).toBeLessThan(worker.indexOf("await seed("));
  });

  it("depends on the drizzle adapter", () => {
    const pkg = readJson(
      path.join(projects.cloudflare.projectPath, "package.json"),
    );
    expect(pkg.dependencies["@authhero/drizzle"]).toBeTruthy();
    expect(pkg.devDependencies.wrangler).toBeTruthy();
  });
});

describe("cloudflare template with --github-ci", () => {
  it("creates workflows and semantic-release config", () => {
    const { projectPath } = projects["cloudflare-ci"];
    for (const file of [
      ".github/workflows/unit-tests.yml",
      ".github/workflows/deploy-dev.yml",
      ".github/workflows/release.yml",
      ".releaserc.json",
    ]) {
      expect(exists(projectPath, file), `${file} should exist`).toBe(true);
    }
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.devDependencies["semantic-release"]).toBeTruthy();
    expect(pkg.scripts["type-check"]).toBeTruthy();
    expect(pkg.scripts.test).toBeTruthy();
  });
});

describe("WFP dispatcher template", () => {
  it("gets wrangler.local.toml but no .dev.vars (no at-rest data)", () => {
    const { projectPath } = projects["wfp-dispatcher"];
    expect(exists(projectPath, "wrangler.local.toml")).toBe(true);
    expect(exists(projectPath, ".dev.vars")).toBe(false);
  });

  it("only depends on proxy + drizzle", () => {
    const pkg = readJson(
      path.join(projects["wfp-dispatcher"].projectPath, "package.json"),
    );
    expect(pkg.dependencies["@authhero/proxy"]).toBeTruthy();
    expect(pkg.dependencies["@authhero/drizzle"]).toBeTruthy();
    expect(pkg.dependencies.authhero).toBeUndefined();
  });
});

describe.each(["wfp-tenant", "control-plane"] as const)(
  "%s template",
  (name) => {
    it("generates both encryption keys in .dev.vars", () => {
      const devVars = readFile(projects[name].projectPath, ".dev.vars");
      expectValidEncryptionKey(devVars, "ENCRYPTION_KEY");
      expectValidEncryptionKey(devVars, "CONTROL_PLANE_ENCRYPTION_KEY");
    });

    it("generates the sync secret in .dev.vars", () => {
      const devVars = readFile(projects[name].projectPath, ".dev.vars");
      expectValidEncryptionKey(devVars, "WFP_INTERNAL_SYNC_SECRET");
    });

    it("depends on authhero + multi-tenancy + drizzle + cloudflare-adapter", () => {
      const pkg = readJson(
        path.join(projects[name].projectPath, "package.json"),
      );
      expect(pkg.dependencies.authhero).toBeTruthy();
      expect(pkg.dependencies["@authhero/multi-tenancy"]).toBeTruthy();
      expect(pkg.dependencies["@authhero/drizzle"]).toBeTruthy();
      // The control plane pushes with `createDispatchSyncConfig` and the tenant
      // receives with `createWfpTenantApp`, both from the `/wfp` subpath.
      expect(pkg.dependencies["@authhero/cloudflare-adapter"]).toBeTruthy();
    });

    it("`npm run setup` never overwrites existing config or keys", () => {
      const { projectPath } = projects[name];
      const pkg = readJson(path.join(projectPath, "package.json"));
      const devVarsPath = path.join(projectPath, ".dev.vars");
      const localTomlPath = path.join(projectPath, "wrangler.local.toml");
      const devVars = fs.readFileSync(devVarsPath, "utf8");
      const localToml = fs.readFileSync(localTomlPath, "utf8");

      // What an operator has done by the time they run setup: real ids in the
      // local config, and generated keys in .dev.vars.
      fs.writeFileSync(localTomlPath, `${localToml}\n# edited\n`);
      execSync(pkg.scripts.setup, { cwd: projectPath, stdio: "pipe" });

      expect(fs.readFileSync(devVarsPath, "utf8")).toBe(devVars);
      expect(fs.readFileSync(localTomlPath, "utf8")).toContain("# edited");
    });
  },
);

describe("control-plane template sync wiring", () => {
  it("pushes to tenants through a dispatch namespace binding", () => {
    const { projectPath } = projects["control-plane"];
    const wrangler = readFile(projectPath, "wrangler.toml");
    expect(wrangler).toContain("[[dispatch_namespaces]]");
    expect(wrangler).toContain('binding = "DISPATCHER"');
    expect(wrangler).toContain('namespace = "authhero-tenants"');

    const index = readFile(projectPath, "src/index.ts");
    expect(index).toContain("createDispatchSyncConfig");
    expect(index).toContain("controlPlane: true");
    // The control plane tenant's secrets travel as `cp` ciphertext, so the
    // tenant's key ring can decrypt them. Only when the ring has that key:
    // encrypting under a missing key id throws.
    expect(index).toContain('"cp"');
    expect(index).toContain("ring.keys?.cp");
    // A push to a WFP tenant is refused, naming the key, when the control plane
    // encrypts without it: the tenant could not read what it was sent.
    expect(index).toContain("cannotShareSecrets");
  });

  it("forwards a ready wfp tenant's calls to its own Worker", () => {
    // An admin UI sends tenant-scoped calls here with a `tenant-id` header. For
    // a `wfp` tenant they must reach that tenant's Worker and database, or the
    // control plane answers from its own database, where the tenant has no data.
    const { projectPath } = projects["control-plane"];
    const index = readFile(projectPath, "src/index.ts");
    expect(index).toContain("createWfpForwardMiddleware");
    expect(index).toMatch(/tenantDispatch: createWfpForwardMiddleware\(\{/);
    expect(index).toContain("controlPlaneTenantId: CONTROL_PLANE_TENANT_ID");
  });

  it("answers the Team page from the control plane's own database", () => {
    // A team is an organization on the control plane named like the tenant, so
    // the control plane serves `/tenant-members` itself. Mounting it also keeps
    // the route out of `tenantDispatch`, which would send it to a tenant Worker
    // that cannot answer it.
    const { projectPath } = projects["control-plane"];
    const index = readFile(projectPath, "src/index.ts");
    expect(index).toContain("createLocalTenantMembersBackend");
    expect(index).toMatch(/tenantMembers: \{/);
    expect(index).toContain("controlPlaneTenantId: CONTROL_PLANE_TENANT_ID");
  });

  it("hashes config the way a sync copies it, so the status can agree", () => {
    // A sync copies secrets as stored (ciphertext). The sync status, verify and
    // rollouts hash through the adapter they are given, so they must be given
    // the stored layer too, or `drifted` is true for every tenant whose chain
    // holds an encrypted secret.
    const { projectPath } = projects["control-plane"];
    const index = readFile(projectPath, "src/index.ts");
    expect(index).toContain("storedDataAdapter: rawAdapter");
    expect(index).toContain("createInProcessSyncConfig(rawAdapter");
    expect(readFile(projectPath, "src/app.ts")).toContain(
      "storedDataAdapter: options.storedDataAdapter",
    );
  });

  it("allows only the origins it is configured with", () => {
    // Echoing the request's `Origin` into the allow list would let every site
    // call the management API from a browser.
    const { projectPath } = projects["control-plane"];
    const index = readFile(projectPath, "src/index.ts");
    expect(index).not.toContain('request.headers.get("Origin")');
    expect(index).toContain("env.ALLOWED_ORIGINS");
    expect(readFile(projectPath, "src/types.ts")).toContain(
      "ALLOWED_ORIGINS?: string",
    );
  });

  it("reads ALLOWED_ORIGINS as a comma-separated list", () => {
    // Run the generated expression itself, so the test follows the template
    // rather than a copy of it. The preflight behaviour around the list (a
    // listed origin allowed, an unknown one given no header) is the core's, and
    // is covered by authhero's management-api CORS tests.
    const { projectPath } = projects["control-plane"];
    const index = readFile(projectPath, "src/index.ts");
    const expression = index.match(
      /allowedOrigins:\s*(\(env\.ALLOWED_ORIGINS[\s\S]*?\.filter\(Boolean\)),/,
    )?.[1];
    expect(expression, "the allowedOrigins expression").toBeTruthy();

    const allowedOrigins = new Function(
      "env",
      `return ${expression};`,
    ) as (env: { ALLOWED_ORIGINS?: string }) => string[];

    expect(
      allowedOrigins({
        ALLOWED_ORIGINS: "https://a.example.com, https://b.example.com ,",
      }),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
    expect(allowedOrigins({})).toEqual([]);
    expect(allowedOrigins({ ALLOWED_ORIGINS: "" })).toEqual([]);
    expect(allowedOrigins({ ALLOWED_ORIGINS: " , ," })).toEqual([]);
  });

  it("lets ISSUER be set apart from the Worker's own host", () => {
    // Hosts under the ISSUER apex are never looked up as custom domains, so a
    // control plane that always used its own host as the apex could only
    // resolve its tenant while it was the only one in the database.
    const { projectPath } = projects["control-plane"];
    expect(readFile(projectPath, "src/index.ts")).toContain("env.ISSUER ||");
    expect(readFile(projectPath, "src/types.ts")).toContain("ISSUER?: string");
    // Calls with a `tenant-id` header skip the custom-domain lookup, so tokens
    // minted on this host must still be accepted for the control plane tenant.
    expect(readFile(projectPath, "src/index.ts")).toContain(
      "additionalIssuers",
    );
  });

  it("does not point anyone at the removed sync route or stub", () => {
    // `POST /internal/tenants/:id/sync-defaults` and `buildTenantAdapters()`
    // were removed; neither the templates nor the scaffolder's own messages may
    // still send people to them.
    const removed = /internal\/tenants|buildTenantAdapters/;
    const { projectPath } = projects["control-plane"];
    for (const file of [
      "src/index.ts",
      "src/app.ts",
      "README.md",
      "wrangler.toml",
    ]) {
      expect(readFile(projectPath, file)).not.toMatch(removed);
    }
    expect(readFile(packageRoot, "src/index.ts")).not.toMatch(removed);
  });

  it("has no stub left that answers 501", () => {
    const { projectPath } = projects["control-plane"];
    expect(readFile(projectPath, "src/index.ts")).not.toContain(
      "buildTenantAdapters",
    );
    expect(readFile(projectPath, "src/app.ts")).not.toContain(
      "/internal/tenants/",
    );
  });

  it("applies the control-plane migration set into its own table", () => {
    const { projectPath } = projects["control-plane"];
    const wrangler = readFile(projectPath, "wrangler.toml");
    expect(wrangler).toContain("drizzle-control-plane");
    expect(wrangler).toContain(
      'migrations_table = "d1_migrations_control_plane"',
    );

    const { scripts } = readJson(path.join(projectPath, "package.json"));
    expect(scripts["db:migrate:control-plane:remote"]).toContain(
      "AUTH_DB_CONTROL_PLANE_MIGRATIONS",
    );
    expect(scripts.migrate).toContain("AUTH_DB_CONTROL_PLANE_MIGRATIONS");
  });
});

describe("wfp-tenant template sync wiring", () => {
  it("receives pushes through createWfpTenantApp", () => {
    const { projectPath } = projects["wfp-tenant"];
    const index = readFile(projectPath, "src/index.ts");
    expect(index).toContain("createWfpTenantApp");
    expect(index).toContain("@authhero/cloudflare-adapter/wfp");
    expect(exists(projectPath, "src/app.ts")).toBe(false);
  });

  it("declares the variables the worker reads from its environment", () => {
    const { projectPath } = projects["wfp-tenant"];
    const wrangler = readFile(projectPath, "wrangler.toml");
    for (const name of [
      "ISSUER",
      "TENANT_ID",
      "CONTROL_PLANE_TENANT_ID",
      "CONTROL_PLANE_ISSUER",
    ]) {
      expect(wrangler, `${name} should be in [vars]`).toMatch(
        new RegExp(`^${name} = `, "m"),
      );
    }
  });
});

describe("aws-sst template", () => {
  it("creates the expected files", () => {
    const { projectPath } = projects["aws-sst"];
    for (const file of [
      "sst.config.ts",
      ".env",
      "src/index.ts",
      "src/app.ts",
      "src/seed.ts",
      "copy-assets.js",
    ]) {
      expect(exists(projectPath, file), `${file} should exist`).toBe(true);
    }
    expectValidEncryptionKey(readFile(projectPath, ".env"), "ENCRYPTION_KEY");
  });

  it("depends on the published aws adapter package name", () => {
    const { projectPath } = projects["aws-sst"];
    const pkg = readJson(path.join(projectPath, "package.json"));
    // The package on npm is @authhero/aws-adapter — @authhero/aws does not
    // exist and would fail `npm install` on every scaffolded project.
    expect(pkg.dependencies["@authhero/aws-adapter"]).toBeTruthy();
    expect(pkg.dependencies["@authhero/aws"]).toBeUndefined();
    expect(readFile(projectPath, "src/seed.ts")).toContain(
      `from "@authhero/aws-adapter"`,
    );
    expect(readFile(projectPath, "src/index.ts")).toContain(
      `from "@authhero/aws-adapter"`,
    );
  });

  it("pins SST v4 and keeps sst.config.ts on the components v4 supports", () => {
    const { projectPath } = projects["aws-sst"];
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.devDependencies.sst).toBe("^4.0.0");

    // SST v4 needs no config rewrite as long as the app sticks to SST's own
    // components — the breaking changes are in the underlying Pulumi AWS
    // provider, which only leaks through `transform` or a direct
    // `@pulumi/aws` import. Neither may appear here.
    // https://sst.dev/docs/migrate-from-v3/
    const config = readFile(projectPath, "sst.config.ts");
    expect(config).not.toContain("@pulumi/aws");
    expect(config).not.toContain("transform:");
  });
});

describe("proxy template", () => {
  it("creates a minimal static-config worker", () => {
    const { projectPath } = projects.proxy;
    expect(exists(projectPath, "wrangler.toml")).toBe(true);
    expect(exists(projectPath, "src/index.ts")).toBe(true);
    expect(exists(projectPath, "src/proxy.config.ts")).toBe(true);
    expect(exists(projectPath, ".env")).toBe(false);
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.dependencies["@authhero/proxy"]).toBeTruthy();
    expect(pkg.dependencies.authhero).toBeUndefined();
  });
});

describe("error handling", () => {
  it("fails when the target directory already exists", async () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "taken"));
      const result = await scaffold("taken", ["--template", "local"], dir);
      expect(result.exitCode).toBe(1);
      expect(result.stdout + result.stderr).toContain("already exists");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("rejects an unknown template", async () => {
    const dir = makeTempDir();
    try {
      const result = await runCli(
        ["bad-template", "--template", "nope", "--yes"],
        dir,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stdout + result.stderr).toContain("Invalid template");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("SAML signing", () => {
  // Without a samlSigner, AuthHero refuses the logins of SAML applications.
  it.each([
    ["local", "src/app.ts"],
    ["local-workspace-multi", "src/app.ts"],
    ["cloudflare", "src/app.ts"],
    ["wfp-tenant", "src/index.ts"],
    ["control-plane", "src/app.ts"],
    ["aws-sst", "src/app.ts"],
  ] as const)("%s passes a samlSigner", (name, file) => {
    const { projectPath } = projects[name];
    expect(readFile(projectPath, file)).toContain(
      "samlSigner: new LocalSamlSigner()",
    );
    const pkg = readJson(path.join(projectPath, "package.json"));
    expect(pkg.dependencies["@authhero/saml"]).toBeTruthy();
  });
});
