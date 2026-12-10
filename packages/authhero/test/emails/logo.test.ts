import { describe, it, expect, beforeEach } from "vitest";
import { Context } from "hono";
import { getTestServer } from "../helpers/test-server";
import {
  emailLogoUrl,
  sendCode,
  sendEmailVerificationCode,
  sendInvitation,
  sendLink,
  sendResetPassword,
  sendResetPasswordCode,
  sendSignupValidateEmailAddress,
  sendTestEmail,
  sendValidateEmailAddress,
} from "../../src/emails";
import { DEFAULT_BRANDING } from "../../src/constants/defaultBranding";
import { Bindings, Variables } from "../../src/types";

describe("emailLogoUrl", () => {
  it("keeps an absolute http(s) logo URL", () => {
    expect(emailLogoUrl("https://cdn.example.com/logo.png")).toBe(
      "https://cdn.example.com/logo.png",
    );
    expect(emailLogoUrl("http://cdn.example.com/logo.png")).toBe(
      "http://cdn.example.com/logo.png",
    );
  });

  it("treats a missing logo as no logo", () => {
    expect(emailLogoUrl(undefined)).toBe("");
    expect(emailLogoUrl(null)).toBe("");
    expect(emailLogoUrl("")).toBe("");
    expect(emailLogoUrl("   ")).toBe("");
  });

  it("treats the built-in AuthHero logo as no logo", () => {
    expect(emailLogoUrl(DEFAULT_BRANDING.logo_url)).toBe("");
  });

  it("keeps a tenant logo whose path matches the built-in one", () => {
    const url = `https://cdn.example.com${DEFAULT_BRANDING.logo_url}`;
    expect(emailLogoUrl(url)).toBe(url);
  });

  it("treats relative and non-http URLs as no logo", () => {
    expect(emailLogoUrl("/images/logo.png")).toBe("");
    expect(emailLogoUrl("logo.png")).toBe("");
    expect(emailLogoUrl("//cdn.example.com/logo.png")).toBe("");
    expect(emailLogoUrl("data:image/png;base64,AAAA")).toBe("");
  });

  it("treats malformed absolute URLs as no logo", () => {
    expect(emailLogoUrl("https://?logo")).toBe("");
    expect(emailLogoUrl("https://#x")).toBe("");
    expect(emailLogoUrl("http://:80/x")).toBe("");
    expect(emailLogoUrl("https://")).toBe("");
  });
});

describe("email logo", () => {
  let testServer: Awaited<ReturnType<typeof getTestServer>>;
  let ctx: Context<{ Bindings: Bindings; Variables: Variables }>;

  const user: any = {
    user_id: "email|userId",
    email: "user@example.com",
    email_verified: false,
    connection: "email",
    provider: "email",
    is_social: false,
    login_count: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const authParams: any = {
    client_id: "clientId",
    redirect_uri: "https://example.com/callback",
    response_type: "code",
    scope: "openid profile email",
  };

  // Every sender that renders the shared email layout.
  const senders: Record<string, () => Promise<unknown>> = {
    "reset password by link": () =>
      sendResetPassword(ctx, "user@example.com", "code", "state"),
    "reset password by code": () =>
      sendResetPasswordCode(ctx, "user@example.com", "123456"),
    "login code": () =>
      sendCode(ctx, { to: "user@example.com", code: "123456" }),
    "magic link": () =>
      sendLink(ctx, { to: "user@example.com", code: "123456", authParams }),
    "verify email by link": () => sendValidateEmailAddress(ctx, user),
    "verify email by code": () =>
      sendEmailVerificationCode(ctx, user, "123456"),
    "signup verify email": () =>
      sendSignupValidateEmailAddress(ctx, user.email, "123456", "state"),
    invitation: () =>
      sendInvitation(ctx, {
        to: "user@example.com",
        invitationUrl: "https://example.com/invite",
        organizationName: "Acme",
        ttlSec: 3600,
      }),
    "send test": () =>
      sendTestEmail(ctx, {
        to: "user@example.com",
        templateName: "reset_email_by_code",
      }),
  };

  beforeEach(async () => {
    testServer = await getTestServer({ mockEmail: true });
    ctx = {
      env: testServer.env,
      var: { tenant_id: "tenantId", client_id: "clientId" },
      set: () => {},
      req: {
        method: "POST",
        path: "/test",
        queries: () => ({}),
        header: (name: string) => (name === "host" ? "localhost" : undefined),
      },
      executionCtx: {
        waitUntil: () => {},
        passThroughOnException: () => {},
      },
    } as any;
  });

  const lastEmail = () => {
    const emails = testServer.getSentEmails();
    expect(emails).toHaveLength(1);
    return emails[0]!;
  };

  it("escapes the tenant name in the header", async () => {
    await testServer.env.data.tenants.update("tenantId", {
      friendly_name: "Acme <Partners>",
    });

    await sendResetPasswordCode(ctx, "user@example.com", "123456");

    const email = lastEmail();
    expect(email.html).toContain("Acme &lt;Partners&gt;");
    expect(email.html).not.toContain("<Partners>");
  });

  for (const [name, send] of Object.entries(senders)) {
    describe(name, () => {
      it("shows the tenant name and no image without branding", async () => {
        await send();

        const email = lastEmail();
        expect(email.html).not.toContain("<img");
        expect(email.html).toContain("Test Tenant");
        if ("logo" in email.data) expect(email.data.logo).toBe("");
      });

      it("treats the built-in or a relative logo as no logo", async () => {
        await testServer.env.data.branding.set("tenantId", {
          logo_url: DEFAULT_BRANDING.logo_url,
        });

        await send();

        const email = lastEmail();
        expect(email.html).not.toContain("<img");
        expect(email.html).not.toContain(DEFAULT_BRANDING.logo_url!);
        if ("logo" in email.data) expect(email.data.logo).toBe("");
      });

      it("keeps the tenant's absolute logo", async () => {
        await testServer.env.data.branding.set("tenantId", {
          logo_url: "https://cdn.example.com/logo.png",
        });

        await send();

        const email = lastEmail();
        expect(email.html).toMatch(
          /<img[^>]+src="https:\/\/cdn\.example\.com\/logo\.png"/,
        );
        if ("logo" in email.data) {
          expect(email.data.logo).toBe("https://cdn.example.com/logo.png");
        }
      });
    });
  }
});
