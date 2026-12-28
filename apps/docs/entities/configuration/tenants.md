---
title: Tenants
description: Learn about multi-tenancy in AuthHero for isolating users, applications, and settings across customers, environments, or regions.
---

# Tenants

In AuthHero, a tenant represents a logical isolation of users, applications, and authentication settings. Multi-tenancy allows you to manage multiple authentication domains within a single AuthHero instance.

## What is a Tenant?

A tenant is the top-level organizational unit in AuthHero. Each tenant has:

- **Isolated data**: Users, applications, connections, and settings are specific to each tenant
- **Unique configuration**: Custom branding, authentication rules, and security policies
- **Separate domains**: Each tenant can have its own custom domain
- **Independent billing**: For SaaS deployments, tenants typically represent separate customers

## Use Cases

### Multi-Customer SaaS

If you're building a B2B SaaS application, each of your customers would be a separate tenant:

```
Tenant: customer-a
├── Users: customer-a's employees
├── Applications: customer-a's apps
└── Branding: customer-a's logo and colors

Tenant: customer-b
├── Users: customer-b's employees
├── Applications: customer-b's apps
└── Branding: customer-b's logo and colors
```

### Environment Separation

Use tenants to separate development, staging, and production environments:

```
Tenant: dev-environment
Tenant: staging-environment
Tenant: production-environment
```

### Regional Isolation

Separate tenants by geographic region for data residency compliance:

```
Tenant: eu-region
Tenant: us-region
Tenant: apac-region
```

## Tenant Settings

Each tenant has configurable settings including:

- **Authentication**: Allowed login methods, password policies, MFA requirements
- **Session management**: Token lifetimes, refresh token behavior
- **Branding**: Custom logos, colors, email templates
- **Security**: CORS settings, allowed callback URLs
- **Flags**: Feature toggles for experimental or enterprise features
- **Rate limit**: `management_api_rate_limit`, the tier that limits the tenant's Management API calls. Unset means no limit, and only the control plane can change it. See [Management API limits](/customization/adapter-interfaces/rate-limit#management-api-limits)

## Multi-Tenancy Architecture

AuthHero supports a control plane pattern where one tenant manages other tenants. This is useful for:

- **Tenant provisioning**: Creating and configuring new tenants programmatically
- **Cross-tenant administration**: Managing users and settings across multiple tenants
- **Billing and analytics**: Aggregating data across all tenants

See the [Multi-Tenancy Package](/customization/multi-tenancy/) for details on implementing multi-tenant architectures.

## Tenant Flags

Tenants support feature flags for enabling/disabling functionality:

### `inherit_global_permissions_in_organizations`

Organization tokens always include the user's tenant-level permissions and roles, with or without this flag (see [Tenant-level and organization-level grants](/security/rbac#tenant-level-and-organization-level-grants)), so the flag no longer changes which permissions a token carries.

The flag lets the global `admin:organizations` permission skip the membership check for organization tokens. The `access:all_organizations` permission skips it without the flag. See [Access to every organization](/entities/identity/organizations#access-to-every-organization).

See [Organizations](/entities/identity/organizations) for more details on permission inheritance.

### `reject_unknown_user_connections`

AuthHero extension, off by default. By default `POST /api/v2/users` accepts a `connection` the tenant doesn't have, so users can be migrated before their connection is set up. With the flag on it answers `400 inexistent_connection`, as Auth0 does, and creates nothing.

A connection is known when the tenant has one with that name or id. The built-in names `email`, `sms` and `Username-Password-Authentication` are also known when the tenant has a connection of that type under another name, because AuthHero itself stores those names. A tenant with no connection of the type gets the `400`.

Before turning the flag on, check which unknown connections are in use. While the flag is off, the tenant log entry of each user created on one has the description `User created with unknown connection`, and the name in its `connection` field:

```http
GET /api/v2/logs?q=type:sapi description:"User created with unknown connection"
```

Add `connection:"<name>"` to see one of them. URL-encode the query. The log marks exactly the requests the flag would refuse. When no new entries appear, turn it on:

```http
PATCH /api/v2/tenants/settings
Content-Type: application/json

{ "flags": { "reject_unknown_user_connections": true } }
```

## API Reference

- [GET /api/v2/tenants](/api/endpoints#get-tenants)
- [POST /api/v2/tenants](/api/endpoints#create-tenant)
- [PATCH /api/v2/tenants/:id](/api/endpoints#update-tenant)
- [DELETE /api/v2/tenants/:id](/api/endpoints#delete-tenant)
