# @authhero/drizzle

AuthHero's primary database adapter, built on [Drizzle ORM](https://orm.drizzle.team/). It runs on SQLite and Cloudflare D1, and ships with ready-made migrations.

For MySQL on PlanetScale, use [`@authhero/kysely-adapter`](https://www.npmjs.com/package/@authhero/kysely-adapter).

## Installation

```bash
npm install authhero @authhero/drizzle drizzle-orm
npm install better-sqlite3   # for SQLite on Node.js
```

## Usage

```typescript
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import createAdapters from "@authhero/drizzle";
import * as schema from "@authhero/drizzle/schema/sqlite";
import { init } from "authhero";

const db = drizzle(new Database("db.sqlite"), { schema });

const { app } = init({ dataAdapter: createAdapters(db) });
```

`@authhero/drizzle/schema/sqlite` is published as TypeScript source. Run your server with a TypeScript-aware runner such as [`tsx`](https://github.com/privatenumber/tsx), or bundle it.

## Migrations

The migrations are in the package's `drizzle/` folder. Point Drizzle's migrator, or `migrations_dir` in your Wrangler config, at `node_modules/@authhero/drizzle/drizzle`. AuthHero manages the schema, so don't generate your own migrations.

See the [Drizzle adapter documentation](https://docs.authhero.net/customization/drizzle/) for Cloudflare D1 and configuration.

## License

Dual-licensed under AGPL-3.0-only or a commercial license. See
[LICENSING.md](https://github.com/sesamyab/authhero/blob/main/LICENSING.md).
