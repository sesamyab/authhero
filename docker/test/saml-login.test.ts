import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import createAdapters from "@authhero/kysely-adapter";
import { LocalSamlVerifier } from "@authhero/saml/local-verifier";
import { ensureSigningKey } from "authhero";

const dockerDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const TENANT_ID = "control_plane";
const CLIENT_ID = "saml-app";
const ACS = "https://sp.example.com/acs";
const USERNAME = "admin";
const EMAIL = "admin@example.com";
const PASSWORD = "Password123!";

let server: ChildProcess;
let output = "";
let origin: string;
let tempDir: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No port")),
      );
    });
  });
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "authhero-docker-"));
  const port = await freePort();
  origin = `http://localhost:${port}`;
  // The real entrypoint, configured only through its environment.
  server = spawn(process.execPath, ["--import", "tsx", "entrypoint.ts"], {
    cwd: dockerDir,
    env: {
      ...process.env,
      PORT: String(port),
      ISSUER: `${origin}/`,
      HTTPS_ENABLED: "false",
      DATABASE_PATH: path.join(tempDir, "db.sqlite"),
      SEED: "true",
      ADMIN_USERNAME: USERNAME,
      ADMIN_PASSWORD: PASSWORD,
    },
  });
  server.stdout?.on("data", (chunk) => (output += chunk));
  server.stderr?.on("data", (chunk) => (output += chunk));

  const deadline = Date.now() + 60_000;
  while (true) {
    const up = await fetch(`${origin}/robots.txt`).then(
      (res) => res.ok,
      () => false,
    );
    if (up) break;
    if (server.exitCode !== null || Date.now() > deadline) {
      throw new Error(`The server did not start:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
});

after(() => {
  server?.kill();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("a SAML login gets a signed response", async () => {
  const db = new Kysely<any>({
    dialect: new SqliteDialect({
      database: new Database(path.join(tempDir, "db.sqlite")),
    }),
  });
  const data = createAdapters(db);
  await data.clients.create(TENANT_ID, {
    client_id: CLIENT_ID,
    name: "SAML app",
    callbacks: [ACS],
    addons: { samlp: { recipient: ACS, audience: "https://sp.example.com" } },
  });
  // The seeded admin only has a username; the assertion's NameID is the email.
  const { users } = await data.users.list(TENANT_ID);
  assert.equal(users.length, 1);
  await data.users.update(TENANT_ID, users[0]!.user_id, {
    email: EMAIL,
    email_verified: true,
  });
  const { key } = await ensureSigningKey(data.keys, {
    tenantId: TENANT_ID,
    type: "saml_encryption",
  });
  await db.destroy();

  const request = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_request1" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${origin}/samlp/${CLIENT_ID}" AssertionConsumerServiceURL="${ACS}"><saml:Issuer>https://sp.example.com</saml:Issuer></samlp:AuthnRequest>`;
  const query = new URLSearchParams({
    SAMLRequest: deflateRawSync(request).toString("base64"),
  });
  const cookies = new Map<string, string>();
  const browse = async (url: URL, form?: Record<string, string>) => {
    const res = await fetch(url, {
      method: form ? "POST" : "GET",
      body: form && new URLSearchParams(form),
      headers: {
        cookie: [...cookies]
          .map(([name, value]) => `${name}=${value}`)
          .join("; "),
      },
      redirect: "manual",
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (name) cookies.set(name, value ?? "");
    }
    return res;
  };

  const start = await browse(new URL(`/samlp/${CLIENT_ID}?${query}`, origin));
  assert.equal(start.status, 302, output);
  const login = new URL(start.headers.get("location")!, origin);
  await browse(login);
  const response = await browse(login, {
    username: USERNAME,
    password: PASSWORD,
  });
  const html = await response.text();
  assert.equal(response.status, 200, `${html}\n${output}`);

  const encoded = /name="SAMLResponse" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(encoded, html);
  const signed = await new LocalSamlVerifier().verifySignedReferences(
    Buffer.from(encoded, "base64").toString("utf8"),
    [key.cert],
  );
  assert.equal(signed.length, 1);
  assert.match(signed[0]!, /admin@example\.com/);
});
