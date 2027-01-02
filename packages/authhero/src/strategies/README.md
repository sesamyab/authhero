# Social Authentication Strategies

This directory contains the social authentication strategy implementations and configurations for AuthHero.

## Overview

Social strategies provide OAuth-based authentication for third-party providers like Google, Facebook, Apple, etc. Each strategy implements the `Strategy` interface and includes:

1. **Authentication Methods**: `getRedirect()` and `validateAuthorizationCodeAndGetUser()`
2. **Display Configuration**: Name, display name, and SVG logo component
3. **Type Safety**: TypeScript types for all strategy configurations

## Strategy Interface

Each social strategy module exports:

```typescript
export type Strategy = {
  displayName: string; // Human-readable name (e.g., "Google")
  logo: FC<{ className?: string }>; // SVG logo component
  getRedirect: (
    ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
    connection: Connection,
  ) => Promise<{ redirectUrl: string; code: string; codeVerifier?: string }>;
  validateAuthorizationCodeAndGetUser: (
    ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
    connection: Connection,
    code: string,
    codeVerifier?: string,
  ) => Promise<UserInfo>;
};
```

Each strategy file exports:

- `displayName` - The display name for UI
- `logo` - The SVG logo component
- `getRedirect()` - Function to generate OAuth redirect URL
- `validateAuthorizationCodeAndGetUser()` - Function to validate code and get user info. Return the provider's `email_verified` with it. A strategy from `env.STRATEGIES` that doesn't return it gets users with an unverified email, who are not linked or matched by email.

## Available Strategies

### Fully Implemented

- **Google OAuth2** (`google-oauth2`) - Google authentication with PKCE
- **Facebook** (`facebook`) - Facebook authentication
- **Apple** (`apple`) - Apple Sign In with private key authentication
- **Vipps** (`vipps`) - Vipps authentication (Norwegian payment provider)
- **GitHub** (`github`) - GitHub OAuth authentication
- **Microsoft Entra ID** (`waad`) - work and school accounts (Azure AD) with PKCE
- **Microsoft Account** (`windowslive`) - personal Microsoft accounts with PKCE

## Usage in Components

### Getting Strategy Configuration

```typescript
import { getSocialStrategy } from "../strategies";

// Get a single strategy
const googleStrategy = getSocialStrategy("google-oauth2");

// Get all available strategies for a client
const socialConnections = client.connections
  .map(({ strategy }) => {
    const strategyObj = getSocialStrategy(strategy);
    return strategyObj ? { name: strategy, ...strategyObj } : null;
  })
  .filter((config): config is NonNullable<typeof config> => config !== null);
```

### Rendering Social Login Buttons

```typescript
{socialConnections.map((config) => {
  const Logo = config.logo;
  return (
    <a
      key={config.name}
      href={`/authorize/redirect?state=${loginSession.id}&connection=${config.name}`}
    >
      <Logo className="h-5 w-5" />
      {config.displayName}
    </a>
  );
})}
```

## Adding a New Strategy

To add a new social authentication strategy:

1. **Create the strategy implementation** (e.g., `linkedin.ts`). OAuth2 provider clients live in the vendored `src/oauth2-client` module (see `providers.ts` for existing ones like `Google`, `Facebook`, `GitHub`); add a provider class there if the generic `OAuth2Client` isn't enough:

   ```typescript
   import { LinkedIn } from "../oauth2-client";
   import { Context } from "hono";
   import { Connection } from "@authhero/adapter-interfaces";
   import { nanoid } from "nanoid";
   import { Bindings, Variables } from "../types";
   import { getAuthUrl } from "../variables";
   import { LinkedInLogo } from "./social-strategies";

   export const displayName = "LinkedIn";
   export const logo = LinkedInLogo;

   export async function getRedirect(ctx, connection) {
     // Implementation
   }

   export async function validateAuthorizationCodeAndGetUser(
     ctx,
     connection,
     code,
   ) {
     // Implementation
   }
   ```

2. **Add the logo** to `social-strategies.tsx`:

   ```typescript
   export const LinkedInLogo: FC<{ className?: string }> = ({ className = "" }) => (
     <svg className={className}>
       {/* SVG path data */}
     </svg>
   );
   ```

3. **Register the strategy** in `index.ts`:

   ```typescript
   import * as linkedin from "./linkedin";

   export function getStrategy(ctx, name): Strategy {
     const strategies: Record<string, Strategy> = {
       // ... existing strategies
       linkedin,
       ...envStrategies,
     };
     // ...
   }

   export function getSocialStrategy(name: string): Strategy | undefined {
     const strategies: Record<string, Strategy> = {
       // ... existing strategies
       linkedin,
     };
     return strategies[name];
   }
   ```

That's it! The strategy is now fully integrated and will automatically appear in UI components.

## Logo Components

All logo components are exported from `social-strategies.tsx` and follow this signature:

```typescript
type LogoComponent = FC<{ className?: string }>;
```

This allows consumers to control the size and styling via className:

```typescript
<GoogleLogo className="h-6 w-6 text-blue-500" />
```

## Files

- **`index.ts`** - Main exports, strategy registry, and helper functions
- **`social-strategies.tsx`** - Social strategy type definitions and logo components
- **`google-oauth2.ts`** - Google OAuth implementation with PKCE
- **`facebook.ts`** - Facebook OAuth implementation
- **`apple.ts`** - Apple Sign In implementation with private key
- **`vipps.ts`** - Vipps authentication implementation
- **`github.ts`** - GitHub OAuth implementation
- **`microsoft-entra.ts`** - Microsoft identity platform client shared by `waad` and `windowslive`
- **`waad.ts`** - Microsoft Entra ID (work and school accounts)
- **`windowslive.ts`** - Microsoft Account (personal accounts)
- **`saml.ts`** - SAML authentication implementation

## Strategy-Specific Implementation Notes

### GitHub Strategy

- Uses GitHub OAuth Apps
- Requires `client_id` and `client_secret` in connection options
- Default scope: `user:email`
- Fetches user profile and verified email addresses from GitHub API
- Returns user ID as string, name, email, and avatar URL

### Microsoft Entra ID Strategy (`waad`)

- Uses the Microsoft identity platform v2.0 endpoints
- Requires `client_id` and `client_secret` in connection options
- Optional `realms` field: the directory users sign in from
  - `{directory id}` - a directory (tenant) id, e.g. `8eaef023-2b34-4da1-9baa-8bc8c9d6a490` (recommended)
  - `{domain}` - a domain verified in the directory, e.g. `contoso.com` (recommended)
  - `organizations` - work and school accounts of any directory (the default when `realms` is unset)
  - `common` - any directory and personal Microsoft accounts
  - `consumers` - personal Microsoft accounts only
- User ids are `waad|{sub}`. A login only matches users of its own connection.
- With a directory id or a domain in `realms`, a login whose subject is not
  known yet also matches a user of the connection by email, if the ID token
  was issued by that directory (`tid` and `iss`). Otherwise (unset, `common`,
  `organizations`, `consumers` or an unrecognized value) it matches the
  subject only, and the email is stored with `email_verified: false`, so it
  never links to another account. `xms_edov: false` in the token has the same
  effect.
- A login with an empty subject is refused.
- Uses PKCE
- Default scope: `openid profile email`

### Microsoft Account Strategy (`windowslive`)

- Personal Microsoft accounts only: always uses the `consumers` endpoint and
  ignores `realms`
- User ids are `windowslive|{sub}`
- Default scope: `openid profile email`

## Benefits of This Architecture

1. **Type Safety**: Full TypeScript support with proper interfaces
2. **Self-Contained Strategies**: Each strategy module includes all its metadata (name, logo, methods)
3. **Easy Extension**: Add new strategies with minimal boilerplate
4. **Reusable Components**: Logo components can be used anywhere
5. **Dynamic Rendering**: Components automatically adapt to available strategies
6. **Maintainability**: No wrapper configs needed - everything is in the strategy file
7. **Clean API**: Simple `getSocialStrategy()` function returns everything you need
