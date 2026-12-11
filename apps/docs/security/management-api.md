---
title: Management API Security
description: How the AuthHero Management API is authenticated and authorized.
---

# Management API Security

The Management API (`/api/v2/*`) is protected by OAuth2 access tokens. This page explains how authentication and authorization work for management operations.

## Authentication

To call the Management API, obtain an access token using the client credentials flow:

```http
POST /oauth/token
{
  "client_id": "your-management-client-id",
  "client_secret": "your-management-client-secret",
  "audience": "https://your-auth-domain/api/v2/",
  "grant_type": "client_credentials"
}
```

Include the token in the `Authorization` header:

```http
GET /api/v2/users
Authorization: Bearer {access_token}
```

## Scopes

Management API access is controlled by scopes. Request only the scopes your application needs:

| Scope | Access |
| --- | --- |
| `read:users` | List and get users |
| `create:users` | Create new users |
| `update:users` | Update user properties |
| `delete:users` | Delete users |
| `read:clients` | List and get applications, without their keys |
| `read:client_keys` | List and get applications, with their keys |
| `update:clients` | Update application settings |
| `read:connections` | List and get connections |
| `read:roles` | List and get roles |
| `create:roles` | Create roles |
| `read:organizations` | List and get organizations |
| `create:organizations` | Create organizations |

The full scope list mirrors Auth0's Management API scopes.

### Application keys

As in Auth0, `client_secret`, `encryption_key`, `signing_keys` and `client_authentication_methods` are write-only for most callers. `GET /api/v2/clients` and `GET /api/v2/clients/{id}`, and the response of `PATCH /api/v2/clients/{id}`, include them only when the token holds `read:client_keys` or `read:client_credentials`; with `read:clients` alone the application is returned without them. Filtering (`q`) or sorting on one of these fields also needs that scope, otherwise the request fails with `400`.

`POST /api/v2/clients` always returns the new application with its `client_secret`, so save it then if the caller cannot read keys. A `PATCH` that leaves out `client_secret`, or sends it empty, keeps the stored secret.

Changing these fields needs a key scope too, otherwise the request fails with `403`:

| Field | `PATCH /api/v2/clients/{id}` | `POST /api/v2/clients` |
| --- | --- | --- |
| `client_secret`, `encryption_key`, `signing_keys` | `update:client_keys` | `create:client_keys` or `update:client_keys` |
| `client_authentication_methods` | `update:client_credentials` or `update:client_keys` | `create:client_credentials` or `create:client_keys` |

Sending back the stored value is not a change, so a form that saves the whole application it loaded keeps working. A secret generated on create needs no extra scope.

## Tenant Isolation

Every Management API request is scoped to a single tenant. The tenant is determined from the request context (domain, token claims, or path). A management token for Tenant A cannot access Tenant B's resources.

## Best Practices

- Use **separate management clients** for different services (admin UI, background jobs, etc.)
- Request **minimum scopes** needed for each client
- **Rotate client secrets** periodically
- **Audit management API access** through the logs system
