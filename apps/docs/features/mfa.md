---
title: Multi-Factor Authentication
description: Guide to enabling MFA in AuthHero — TOTP, SMS, and WebAuthn/Passkeys.
---

# Multi-Factor Authentication

AuthHero supports multiple MFA factors: TOTP (authenticator apps), SMS, and WebAuthn (security keys and passkeys). All factors are managed through a unified **Authentication Methods** model — the same API is used regardless of factor type.

## Supported Factors

| Factor              | Guardian Name       | Type in API         | Description                                                                       |
| ------------------- | ------------------- | ------------------- | --------------------------------------------------------------------------------- |
| TOTP                | `otp`               | `totp`              | Authenticator apps (Google Authenticator, Authy, 1Password, etc.)                 |
| SMS                 | `sms`               | `phone`             | One-time code via text message                                                    |
| WebAuthn (Roaming)  | `webauthn-roaming`  | `webauthn-roaming`  | Cross-platform security keys (YubiKey, etc.)                                      |
| WebAuthn (Platform) | `webauthn-platform` | `webauthn-platform` | Built-in biometrics (Touch ID, Windows Hello, etc.)                               |
| Passkey             | —                   | `passkey`           | Synced discoverable credentials — can be used for both passwordless login and MFA |

## Quick Start: TOTP

TOTP requires no external provider.

### 1. Enable the OTP Factor

```bash
curl -X PUT /api/v2/guardian/factors/otp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'
```

### 2. Set the MFA Policy

```bash
curl -X PUT /api/v2/guardian/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '["all-applications"]'
```

### User Enrollment Flow (TOTP)

When a user without an authentication method logs in:

1. User enters credentials (password, social login, etc.)
2. User is redirected to the **TOTP Enrollment** screen (`/u/mfa/totp-enrollment`)
3. A QR code and manual secret key are displayed
4. User scans the QR code with their authenticator app
5. User enters the 6-digit code from their app to verify
6. On success, the authentication method is confirmed and login completes

On subsequent logins, the user is shown the **TOTP Challenge** screen (`/u/mfa/totp-challenge`) and enters the current code from their authenticator app.

## Quick Start: SMS

SMS-based MFA sends a one-time code via text message.

### Prerequisites

- A configured SMS provider (Twilio, Vonage, or AWS SNS)
- SMS provider credentials (e.g., Twilio Account SID, Auth Token, and a sending phone number)

### 1. Configure SMS Provider

```bash
# Select Twilio as the SMS provider
curl -X PUT /api/v2/guardian/factors/sms/selected-provider \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider": "twilio"}'

# Configure Twilio credentials
curl -X PUT /api/v2/guardian/factors/sms/providers/twilio \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "sid": "AC...",
    "auth_token": "your_auth_token",
    "from": "+15551234567"
  }'
```

The auth token is write-only. The Management API returns `********` in its place, here and as `mfa.twilio.auth_token` on the tenant (`/api/v2/tenants` and `/api/v2/tenants/settings`), and audit events redact it. A write that leaves the token out, blank or as `********` keeps the stored one.

### 2. Enable the SMS Factor

```bash
curl -X PUT /api/v2/guardian/factors/sms \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'
```

### 3. Set the MFA Policy

```bash
curl -X PUT /api/v2/guardian/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '["all-applications"]'
```

### User Enrollment Flow (SMS)

When a user without an authentication method logs in:

1. User enters credentials (password, social login, etc.)
2. User is redirected to the **MFA Phone Enrollment** screen (`/u/mfa/phone-enrollment`)
3. User enters their phone number
4. A 6-digit verification code is sent via SMS
5. User enters the code on the **MFA Phone Challenge** screen (`/u/mfa/phone-challenge`)
6. On success, the authentication method is confirmed and login completes

On subsequent logins, the user skips enrollment and goes directly to SMS verification.

## WebAuthn and Passkeys

WebAuthn enables phishing-resistant MFA using security keys or platform biometrics. AuthHero supports three WebAuthn-based authentication method types:

- **`webauthn-roaming`** — Cross-platform authenticators like YubiKey, Titan Security Key
- **`webauthn-platform`** — Built-in platform authenticators like Touch ID, Face ID, Windows Hello
- **`passkey`** — Synced discoverable credentials that can serve as both primary login and MFA

### Key Concepts

**Same credential, different flows**: A passkey registered for a user can be used as a first factor (passwordless) or as a second factor (after password). The login flow context determines its role — no per-credential role flags are needed.

**Authentication Methods model**: WebAuthn credentials are stored alongside TOTP and SMS methods in the unified Authentication Methods API. Each WebAuthn method stores:

| Field                  | Description                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `credential_id`        | Base64url-encoded credential identifier                                             |
| `public_key`           | Base64url-encoded COSE public key                                                   |
| `sign_count`           | Signature counter for clone detection                                               |
| `credential_backed_up` | Whether the credential is synced (e.g., iCloud Keychain)                            |
| `transports`           | Array of supported transports (`"internal"`, `"usb"`, `"ble"`, `"nfc"`, `"hybrid"`) |
| `friendly_name`        | User-chosen label (e.g., "My iPhone", "YubiKey 5C")                                 |

### Enable WebAuthn Factors

```bash
# Enable platform authenticators (biometrics)
curl -X PUT /api/v2/guardian/factors/webauthn-platform \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'

# Enable roaming authenticators (security keys)
curl -X PUT /api/v2/guardian/factors/webauthn-roaming \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'
```

### Register a WebAuthn Credential via API

```bash
curl -X POST /api/v2/users/{user_id}/authentication-methods \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "passkey",
    "credential_id": "dGVzdC1jcmVkZW50aWFsLWlk",
    "public_key": "pQECAyYgASFYIE2...",
    "sign_count": 0,
    "credential_backed_up": true,
    "transports": ["internal", "hybrid"],
    "friendly_name": "My iPhone",
    "confirmed": true
  }'
```

## Enrollment Tickets

Enrollment tickets let you invite individual users to set up MFA without enforcing it for all logins. This is useful for gradual rollouts or when you want specific users to enroll before enabling the policy globally.

### Prerequisites

- At least one MFA factor (OTP or SMS) must be enabled on the tenant.
- The MFA policy does **not** need to be set to `always` — tickets work regardless of the policy setting.

### Create a Ticket via API

```bash
curl -X POST /api/v2/guardian/enrollments/ticket \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "user_id": "auth0|671234567890",
    "send_mail": false
  }'
```

Response:

```json
{
  "ticket_id": "abc123...",
  "ticket_url": "https://your-domain.com/u/guardian/enroll?ticket=abc123..."
}
```

Share the `ticket_url` with the user. When they open it, they are redirected to the appropriate enrollment screen (TOTP or SMS) based on the enabled factors.

### Ticket Behavior

- **Single-use** — A ticket can only be redeemed once.
- **Expires after 5 days** — Expired tickets return a 403 error.
- **Factor selection** — If both OTP and SMS factors are enabled, the user is shown a factor selection screen. If only one factor is enabled, they go directly to that enrollment.
- **No login required** — The ticket creates its own session; the user does not need to authenticate first.

### Create a Ticket via the Admin UI

1. Navigate to a user's detail page
2. Go to the **MFA** tab
3. Click **Create Enrollment Ticket**
4. Copy the generated URL from the dialog and share it with the user

### Gradual Rollout Workflow

1. Enable MFA factors (OTP, SMS, or both) — leave the policy set to `never`
2. Send enrollment tickets to users so they can set up MFA at their own pace
3. Monitor authentication methods via the API or the user MFA tab in the Admin UI
4. Once enough users are enrolled, set the policy to `always` to enforce MFA for all logins

## MFA Policies

`PUT /api/v2/guardian/policies` takes Auth0's Guardian policy values. The value is stored on `tenant.mfa.policy`:

| Guardian policies      | Stored `mfa.policy` | Behaviour                                                                                                                                                                   |
| ---------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[]`                   | `never`             | The tenant policy never requires MFA. Post-login actions can still require it per login.                                                                                    |
| `["all-applications"]` | `always`            | MFA is required for every interactive login. `all-applications` can also be written directly to `mfa.policy` and is enforced the same way.                                  |
| `["confidence-score"]` | `confidence-score`  | Adaptive MFA. **Not supported**: AuthHero has no risk score, so this is enforced like `all-applications`, never skipped. It is accepted so Auth0 tooling can round-trip it. |

Any other value is rejected with `400`.

## Optional MFA

To offer MFA without requiring it, enable the factors and leave the policy on `never`:

```bash
curl -X PUT /api/v2/guardian/factors/otp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'

curl -X PUT /api/v2/guardian/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '[]'
```

In the Admin UI this is **Security** > **MFA** with **MFA policy** set to "Never" and the factor toggles on.

Users can then set up a factor in two ways:

- On the account security screen at `/u/account/security`, where a logged-in user can add and remove their own factors.
- With an [enrollment ticket](#enrollment-tickets) that you create for them.

::: warning Enrolling does not turn the challenge on
With the policy on `never`, nobody is challenged at login, including users who have set up a factor. The policy is checked before enrollment is looked at. There is no built-in policy that challenges only the users who enrolled.
:::

### Challenging Only Users Who Enrolled

To make MFA opt-in per user, require it from the `onExecutePostLogin` config hook when the user has a confirmed factor:

```typescript
// The authentication method types that count as an MFA factor here. Match
// them to the factors you enabled: "totp" for OTP, "phone" for SMS.
const MFA_TYPES = ["totp", "phone"];

init({
  // ...
  hooks: {
    onExecutePostLogin: async (event, api) => {
      if (!event.user || !event.tenant) return;

      const methods = await event.ctx.env.data.authenticationMethods.list(
        event.tenant.id,
        event.user.user_id,
      );
      if (methods.some((m) => m.confirmed && MFA_TYPES.includes(m.type))) {
        api.multifactor.enable("any");
      }
    },
  },
});
```

A user with a confirmed factor is challenged at login, unless their browser session already completed MFA. A user without one logs in as before. See [Requiring MFA From a Post-Login Action](#requiring-mfa-from-a-post-login-action) for how the request is applied.

Things to know:

- Filter on the method types, as above. A passkey used for passwordless login is also stored as an authentication method. Counting it would require MFA for a user who has no MFA factor, and send them to enrollment.
- A user who removes their last factor on the account security screen is no longer challenged. If that should not be possible, require MFA by policy or from an action instead.
- This needs the config hook. A stored [Action](./actions.md) cannot do it: the Action `event` does not include the user's enrolled factors, so calling `api.multifactor.enable` there requires MFA from every user the Action applies to.

## Requiring MFA From a Post-Login Action

A post-login action can require MFA for the current login, for example only for one application, a role or an organization. This is the most flexible way to roll MFA out gradually: leave the policy on `never` and require MFA where you need it.

```js
exports.onExecutePostLogin = async (event, api) => {
  if (event.authorization?.roles.includes("admin")) {
    api.multifactor.enable("any", { allowRememberBrowser: false });
  }
};
```

How AuthHero applies it:

- Any provider other than `"none"` (`"any"`, `"guardian"`, `"google-authenticator"`, `"duo"`, ...) requires MFA with any factor the tenant has enabled. The provider does not restrict which factor the user is challenged with.
- `api.multifactor.enable("none")` does nothing. Unlike Auth0, it does not turn MFA off for the login: it never overrides the tenant policy or another action that required MFA.
- If MFA was already completed in the same login (for example because the tenant policy requires it), the user is not challenged again.
- Post-login actions run once per login. The MFA challenge happens after all actions have run and before tokens are issued.
- `allowRememberBrowser: true` lets the user tick "Remember this device" on the challenge, and lets a browser remembered earlier skip this action's MFA. With `false` (the default) a remembered browser is still challenged. See [Remember This Device](#remember-this-device).
- At least one MFA factor must be enabled on the tenant, otherwise the login fails.
- Silent authentication (`prompt=none`) runs post-login actions too. When an action requires MFA and the browser session has not completed it, the response is `interaction_required` instead of tokens, and the application has to send the user through an interactive login. A session that completed MFA, or a remembered browser the action allows, passes silently.

The tenant setting `customize_mfa_in_postlogin_action` is stored for Auth0 parity but has no effect. In Auth0 it enables `api.authentication.challengeWith` / `enrollWith`, which AuthHero does not implement. `api.multifactor.enable` works whatever its value.

## Checking for MFA in the ID Token

When the user completed MFA, the ID token says so in two claims:

```json
{
  "amr": ["mfa"],
  "acr": "http://schemas.openid.net/pape/policies/2007/06/multi-factor"
}
```

Without MFA both claims are left out, also when the application asked for the multi-factor level with [`acr_values`](/api/authorize#login-experience-and-sessions) or the `claims` parameter. Asking for the level does not trigger MFA by itself, so an application that needs it must check the claim and treat a missing one as "no MFA".

ID tokens from a refresh token or silent authentication carry the claims while the user's browser session is active and has completed MFA. `acr_values_supported` in the [discovery document](/standards/openid-connect-discovery) lists the value.

## Remember This Device

After a successful TOTP or SMS challenge, the user can tick **Remember this device for N days**. Later logins of the same user from that browser skip the MFA challenge until the period ends. This is an AuthHero extension for the tenant policy: Auth0 has no tenant setting for it.

The option is offered, and a remembered browser is accepted, only when everything that requires MFA for the login allows it:

| What requires MFA                                                    | Allowed by                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The tenant policy (`always`, `all-applications`, `confidence-score`) | `mfa.allow_remember_browser: true` on the tenant (off by default) |
| A post-login action (`api.multifactor.enable`)                       | The action's `allowRememberBrowser: true`                         |
| Both                                                                 | Both of the above                                                 |

```bash
curl -X PATCH "https://auth.example.com/api/v2/tenants/settings" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mfa": {"allow_remember_browser": true, "remember_browser_lifetime_in_days": 30}}'
```

How it works:

- The browser gets an `HttpOnly` cookie named `{tenant_id}-mfa-remember-browser` holding a random token. Only the token's SHA-256 is stored, as a code of type `mfa_remember_browser` bound to the user, so a database read does not yield usable tokens. One browser can be remembered for up to 5 users.
- `mfa.remember_browser_lifetime_in_days` sets the period (1 to 365, default 30). Lowering it also shortens browsers remembered earlier.
- A remembered browser satisfies MFA but is not MFA: the ID token gets **no** `amr` or `acr` claim, and the browser session is not marked as having completed MFA. Relying parties that check `amr` or `acr` for step-up still see the difference.
- It never skips enrollment: a user with no confirmed MFA enrollment (for example after an admin removed all of their authentication methods) has to enroll again.
- Silent authentication (`prompt=none`) accepts a remembered browser under the same rule: everything that requires MFA for the request has to allow remembering.
- The option is shown on the TOTP and SMS challenge screens (including the challenge that completes a new enrollment). Passkey challenges don't offer it.

To make every browser remembered for a user complete MFA again, for example after a lost device, call Auth0's endpoint:

```bash
curl -X POST "https://auth.example.com/api/v2/users/{user_id}/multifactor/actions/invalidate-remember-browser" \
  -H "Authorization: Bearer $TOKEN"
```

It needs the `update:users` scope and returns `204` (`404` for an unknown user).

## Disabling MFA

To disable MFA:

```bash
curl -X PUT /api/v2/guardian/policies \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '[]'
```

## Using the Admin UI

You can also configure MFA via the [Admin UI](/apps/admin/):

1. Navigate to **Security** > **MFA**
2. On the **Factors & policy** tab, set **MFA policy** to "Always (required for all logins)"
3. Enable the **One-time password (OTP)** toggle (for authenticator apps) or the **SMS** toggle (for text messages)
4. If using SMS, switch to the **SMS provider** tab and enter your Twilio credentials

## Managing Authentication Methods

### List a user's authentication methods

```bash
curl /api/v2/users/{user_id}/authentication-methods \
  -H "Authorization: Bearer $TOKEN"
```

Response example (TOTP):

```json
[
  {
    "id": "01J...",
    "type": "totp",
    "confirmed": true,
    "created_at": "2026-03-23T10:00:00.000Z"
  }
]
```

Response example (SMS):

```json
[
  {
    "id": "01J...",
    "type": "phone",
    "confirmed": true,
    "phone_number": "+15551234567",
    "created_at": "2026-03-22T10:00:00.000Z"
  }
]
```

Response example (Passkey):

```json
[
  {
    "id": "01J...",
    "type": "passkey",
    "confirmed": true,
    "credential_id": "dGVzdC1jcmVkZW50aWFsLWlk",
    "friendly_name": "My iPhone",
    "created_at": "2026-03-28T10:00:00.000Z"
  }
]
```

### Remove an authentication method

```bash
curl -X DELETE /api/v2/users/{user_id}/authentication-methods/{method_id} \
  -H "Authorization: Bearer $TOKEN"
```

### Admin-create an authentication method

```bash
# TOTP
curl -X POST /api/v2/users/{user_id}/authentication-methods \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "totp",
    "totp_secret": "JBSWY3DPEHPK3PXP",
    "confirmed": true
  }'

# SMS
curl -X POST /api/v2/users/{user_id}/authentication-methods \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "phone",
    "phone_number": "+15551234567",
    "confirmed": true
  }'

# Passkey
curl -X POST /api/v2/users/{user_id}/authentication-methods \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "passkey",
    "credential_id": "dGVzdC1jcmVkZW50aWFsLWlk",
    "public_key": "pQECAyYgASFYIE2...",
    "sign_count": 0,
    "transports": ["internal", "hybrid"],
    "friendly_name": "My iPhone",
    "confirmed": true
  }'
```

## Auth0 Compatibility

AuthHero's MFA implementation is compatible with Auth0's Guardian API:

| Auth0 Endpoint                                                            | AuthHero Support                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /api/v2/guardian/factors`                                            | Supported                                                          |
| `PUT /api/v2/guardian/factors/{name}`                                     | Supported                                                          |
| `GET/PUT /api/v2/guardian/policies`                                       | Supported (`confidence-score` is enforced like `all-applications`) |
| Post-login `api.multifactor.enable`                                       | Supported (`"none"` never disables MFA)                            |
| `allowRememberBrowser` / "Remember this device"                           | Supported (no `amr` or `acr` on remembered logins)                 |
| `POST /api/v2/users/{id}/multifactor/actions/invalidate-remember-browser` | Supported                                                          |
| `GET/PUT /api/v2/guardian/factors/sms/selected-provider`                  | Supported                                                          |
| `GET/PUT /api/v2/guardian/factors/sms/providers/twilio`                   | Supported                                                          |
| `POST /api/v2/guardian/enrollments/ticket`                                | Supported                                                          |
| `GET/POST/DELETE /api/v2/users/{id}/authentication-methods`               | Supported                                                          |

## Troubleshooting

### TOTP code not accepted

- Ensure the user's device clock is accurate. TOTP codes are time-based and require the device to be within ~30 seconds of the server time.
- Have the user try the next code that appears in their authenticator app.
- If the user has lost access to their authenticator app, an admin can delete the authentication method and let them re-enroll.

### SMS not being received

- Verify Twilio credentials are correct (check the **SMS Provider** tab in the Admin UI)
- Ensure the `from` phone number is a valid Twilio number
- Check that the SMS factor is enabled (`GET /api/v2/guardian/factors/sms`)
- Verify the MFA policy is set to "always" (`GET /api/v2/guardian/policies`)

### User stuck on MFA screen

- The login session may have expired. The user should restart the login flow.
- Check the login session state — it should be `awaiting_mfa`.

### Removing MFA for a user

Use the management API to delete the user's authentication methods:

```bash
curl -X DELETE /api/v2/users/{user_id}/authentication-methods/{method_id} \
  -H "Authorization: Bearer $TOKEN"
```

Or use the **MFA** tab on the user detail page in the Admin UI.
