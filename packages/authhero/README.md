# Authhero

AuthHero is an open-source OAuth 2.0 and OpenID Connect server that you host yourself. It implements the Auth0 Authentication and Management APIs, so the Auth0 SDKs work with it. It runs on Cloudflare Workers, Node.js, Docker and AWS.

[Website](https://www.authhero.net) · [Documentation](https://docs.authhero.net) · [Coming from Auth0?](https://docs.authhero.net/auth0-comparison/)

## Getting Started

Set up a new project with Authhero in 5 minutes or less:

```bash
npx create-authhero my-auth
```

Alternatively, you can install the npm packages into an existing project and integrate Authhero with your existing setup.

## Installation

Authhero consists of several npm packages that provide different authentication-related functionalities. The package includes four Hono routers, each handling a different aspect of the auth server:

- **Management API (`management-api`)**: Exposes endpoints for managing authentication data, compatible with Auth0's `/api/v2`.
- **Auth API (`auth-api`)**: Implements OAuth2/OIDC endpoints for user authentication.
- **Universal Login (`u2App`, mounted at `/u`)**: The login pages, rendered with the `@authhero/widget` web component.
- **SAML App (`saml-app`)**: Handles SAML authentication endpoints.

## Creating a New Auth Server

To initialize an auth server using Authhero:

```javascript
import { init, createWidgetAssetRoutes } from "authhero";

const config = {
  dataAdapter: params.dataAdapter,
  // Serves the widget bundle (see `widgetHandler` in AuthHeroConfig).
  widgetHandler: params.widgetHandler,
};
const { managementApp, oauthApp, u2App, samlApp } = init(config);

rootApp
  // Mount the widget assets first and mount the universal login app before oauthApp, so they skip oauthApp's per-request tenant middleware.
  .route("/", createWidgetAssetRoutes(config))
  .route("/u", u2App)
  .route("/", oauthApp)
  .route("/api/v2", managementApp)
  .route("/", samlApp);
```

The login pages load the widget from `/widget/*` and `/widget/client.js` (`/u/widget/*` is an alias, where `dist/assets` keeps the bundle). Those routes are registered on the root `app` returned by `init()`. When you compose the routers yourself, as above, mount `createWidgetAssetRoutes` at the root (or serve `/widget/*` yourself). Without a `widgetHandler`, `/widget/authhero-widget.esm.js` returns `404 widget_not_configured`.

## Data Adapters

Authhero uses data adapters to handle persistence. New projects use [`@authhero/drizzle`](https://www.npmjs.com/package/@authhero/drizzle), which runs on SQLite and Cloudflare D1. Use [`@authhero/kysely-adapter`](https://www.npmjs.com/package/@authhero/kysely-adapter) for MySQL on PlanetScale and [`@authhero/aws-adapter`](https://www.npmjs.com/package/@authhero/aws-adapter) for DynamoDB. You can also [write your own](https://docs.authhero.net/customization/adapter-interfaces/).

## Hooks

Authhero supports hooks to customize authentication logic. For example, you can grant roles dynamically using the `onExecuteCredentialsExchange` hook:

```javascript
hooks: {
  onExecuteCredentialsExchange: async (
    event: OnExecuteCredentialsExchangeEvent,
    api: OnExecuteCredentialsExchangeAPI,
  ) => {
    if (event.client.client_id === "sampleClient") {
      api.accessToken.setCustomClaim("roles", "admin");
    }
  }
},
```

### Supported Hooks

- `onExecuteCredentialsExchange`
- `onExecutePreUserRegistration`
- `onExecutePostUserRegistration`
- `onExecutePostLogin`

## Development

### Building

The package uses a multi-step build process that must be run in sequence:

```bash
pnpm build
```

This runs the following steps in order:

1. Clean the `dist` directory
2. Build Tailwind CSS styles
3. Build ShadCN UI styles
4. Build client-side JavaScript
5. Compile TypeScript
6. Build server-side bundle with Vite
7. Generate TypeScript declaration files
8. Copy static assets

**Important:** Always use `pnpm build` rather than running individual build commands or `vite build` directly. The build steps are interdependent and use `emptyOutDir: false` to preserve files built in previous steps. Running commands individually or out of order may result in incomplete or stale artifacts.

To clean build artifacts manually:

```bash
pnpm clean
```

## Email and SMS Service Adapters

Authhero supports email and SMS service adapters for sending authentication-related emails and codes. Provide them as part of your `DataAdapters`:

```typescript
import {
  EmailServiceAdapter,
  SmsServiceAdapter,
} from "@authhero/adapter-interfaces";

const dataAdapter = {
  ...createAdapters(db),
  emailService: myEmailAdapter,
  smsService: mySmsAdapter,
};

const { app } = init({ dataAdapter });
```

## Outbox relay in cron

Authhero uses a transactional outbox to deliver audit events and webhook
dispatches. Events are delivered per-request by default, but you should also
sweep the outbox on a schedule as a safety net for events that failed
in-request delivery (e.g. a transient webhook 5xx).

Use `runOutboxRelay` as the entire body of your scheduled handler — it
builds the same destination array the inline dispatcher uses, mints
per-tenant `auth-service` tokens via the same in-process path, runs
`drainOutbox`, and then `cleanupOutbox`:

```ts
import { runOutboxRelay } from "authhero";

// Cloudflare Workers scheduled handler (one per cron trigger)
export default {
  async scheduled(_event, env) {
    await runOutboxRelay({
      dataAdapter,
      issuer: env.ISSUER,
      webhookInvoker, // same function passed to init()
      retentionDays: 7,
    });
  },
};
```

Passing the same `webhookInvoker` you pass to `init()` is important: without
it, cron-drained `hook.*` events would bypass any custom payload shaping,
auth headers, or non-HTTP transports your invoker implements, and diverge
silently from per-request deliveries.

### Lower-level escape hatches

If you need something custom, `drainOutbox`, `cleanupOutbox`, and
`createDefaultDestinations` are also exported. `createDefaultDestinations`
accepts the same optional `webhookInvoker` so you can wire up invoker
parity without the full one-call wrapper. The underlying destination
classes (`LogsDestination`, `WebhookDestination`,
`RegistrationFinalizerDestination`) and the `EventDestination` interface
are also public.

## Contributing

Contributions are welcome! Feel free to open issues and submit pull requests to improve Authhero.

## License

Dual-licensed under AGPL-3.0-only or a commercial license. See
[LICENSING.md](https://github.com/sesamyab/authhero/blob/main/LICENSING.md).
