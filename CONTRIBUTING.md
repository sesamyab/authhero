# Contributing to AuthHero

Thanks for contributing! Two things to know before your first PR:

## 1. Licensing model

AuthHero is **dual-licensed** — AGPL-3.0-only plus a commercial license (see
[LICENSING.md](./LICENSING.md)). A few integration-surface packages
(`@authhero/adapter-interfaces`, `create-authhero`, `@authhero/widget`) are MIT.

## 2. Contributor License Agreement (CLA)

To keep the dual-licensing model possible, every contributor signs the
[CLA](./CLA.md) once. It grants the maintainer the right to distribute your
contribution under both licenses — you keep full ownership of your work.

The CLA bot will prompt you on your first pull request; signing is a single PR
comment:

> I have read the CLA Document and I hereby sign the CLA

## Development

### Local Setup

Clone and set up the monorepo for development:

```bash
git clone https://github.com/sesamyab/authhero.git
cd authhero
pnpm install
```

### Running a Local Auth Server

The monorepo has no committed demo app. To get a runnable auth server, scaffold
one from the `local` template:

```bash
pnpm create-authhero dev
```

This builds the CLI, scaffolds `packages/create-authhero/auth-server` in
workspace mode, runs its migrations and starts it at `http://localhost:3000`
with SQLite storage (Swagger UI at `/docs`). Re-running the command recreates
the scaffold from scratch, so treat it as disposable — make lasting changes in
`packages/create-authhero/templates/local`.

### Running All Apps

Start all apps in development mode:

```bash
pnpm dev
```

This starts:

- Admin interface
- Documentation site
- Marketing website
- All other apps in parallel

### Running Specific Apps

Use these shortcuts to work with individual apps:

```bash
pnpm admin         # Work with admin interface
pnpm authhero      # Work with main package
pnpm vitepress     # Work with docs
pnpm website       # Work with the marketing site
```

### Running OIDC Conformance Tests

AuthHero is tested against the [OpenID Foundation conformance suite](https://gitlab.com/openid/conformance-suite) via [`apps/conformance-runner`](apps/conformance-runner/), a Playwright-driven runner that boots the suite, seeds a local auth-server, and runs the `oidcc-basic-certification-test-plan`.

**One-time setup:**

1. Clone the conformance suite into `~/conformance-suite` (the scripts expect this path).
2. Add the suite's hostname to `/etc/hosts`:
   ```text
   127.0.0.1   localhost.emobix.co.uk
   ```
3. Install Playwright's Chromium browser:
   ```bash
   pnpm --filter @authhero/conformance-runner exec playwright install chromium
   ```

**Run the suite** from the repo root:

```bash
pnpm conformance:start          # bring up the suite via Docker
pnpm conformance:run            # run the full plan
pnpm conformance:run -- --grep "discovery"   # run a single module
pnpm conformance:report         # open the last HTML report
pnpm conformance:stop           # tear down the suite
```

See [apps/conformance-runner/README.md](apps/conformance-runner/README.md) for environment variables and advanced options.

## Submitting a change

### Making Changes

1. Create a new branch for your changes:

   ```bash
   git checkout -b feature/my-feature
   ```

2. Make your changes and ensure tests pass:

   ```bash
   pnpm test
   ```

3. Format your code:
   ```bash
   pnpm format
   ```

### Creating a Changeset

AuthHero uses [Changesets](https://github.com/changesets/changesets) for version management. When you make changes that should be included in the changelog, create a changeset:

```bash
pnpm changeset
```

This will prompt you to:

1. **Select packages** - Choose which packages are affected by your changes
2. **Select version bump type:**
   - **Patch** (0.0.x) - Bug fixes, documentation updates, non-breaking changes
   - **Minor** (0.x.0) - New features, non-breaking additions
   - **Major** (x.0.0) - Breaking changes that require users to modify their code
3. **Describe your changes** - Write a summary that will appear in the changelog

The changeset will be saved as a markdown file in `.changeset/` and should be committed with your changes.

**Example:**

```bash
$ pnpm changeset
🦋  Which packages would you like to include? › authhero
🦋  What kind of change is this for authhero? › minor
🦋  Please enter a summary for this change:
    Added support for custom email templates
```

### Submitting a Pull Request

1. Push your branch to GitHub
2. Open a pull request with:
   - Clear description of changes
   - Any relevant issue numbers
   - Your changeset(s) included
3. Wait for review and CI checks to pass

### Release Process

Releases are automated via GitHub Actions when changesets are merged to the main branch. The process:

1. Changesets are collected on each PR
2. After merge, a "Version Packages" PR is automatically created
3. When the Version Packages PR is merged, packages are published to npm
