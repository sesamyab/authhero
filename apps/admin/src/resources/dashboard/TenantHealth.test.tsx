import { describe, expect, it } from "vitest";
import {
  attackProtectionCheck,
  customDomainCheck,
  healthSummary,
  emailProviderCheck,
  mfaCheck,
  signingKeyCheck,
} from "./TenantHealth";

const now = new Date("2026-12-16T12:00:00Z");

describe("tenant health checks", () => {
  it("custom domain: none, pending, verified", () => {
    expect(customDomainCheck([]).tone).toBe("neutral");
    expect(customDomainCheck([{ status: "pending" }]).status).toBe("Pending");
    expect(
      customDomainCheck([{ status: "pending" }, { status: "ready" }]).tone,
    ).toBe("success");
  });

  it("email provider: a stub record is not set up", () => {
    expect(emailProviderCheck({ enabled: true, credentials: {} }).status).toBe(
      "Not set up",
    );
    expect(emailProviderCheck({ name: "smtp", enabled: false }).status).toBe(
      "Disabled",
    );
    expect(emailProviderCheck({ name: "smtp" }).tone).toBe("success");
  });

  it("mfa counts the factors that are on", () => {
    expect(mfaCheck({}).status).toBe("Off");
    expect(
      mfaCheck({ mfa: { factors: { otp: true, sms: false, email: true } } })
        .status,
    ).toBe("2 factors on");
  });

  it("attack protection is on only with all three parts", () => {
    const on = { enabled: true };
    expect(attackProtectionCheck({}).status).toBe("Off");
    expect(attackProtectionCheck({ brute_force_protection: on }).status).toBe(
      "1 of 3 on",
    );
    expect(
      attackProtectionCheck({
        brute_force_protection: on,
        breached_password_detection: on,
        suspicious_ip_throttling: on,
      }).tone,
    ).toBe("success");
  });

  it("signing key: age, then expiry", () => {
    expect(signingKeyCheck([], now).status).toBe("No current key");
    expect(
      signingKeyCheck(
        [{ current: true, current_since: "2026-03-01T00:00:00Z" }],
        now,
      ).tone,
    ).toBe("warning");
    expect(
      signingKeyCheck(
        [{ current: true, expires_at: "2027-12-15T00:00:00Z" }],
        now,
      ).status,
    ).toBe("Expires in 363 days");
    expect(
      signingKeyCheck(
        [{ current: true, expires_at: "2026-12-01T00:00:00Z" }],
        now,
      ).tone,
    ).toBe("danger");
  });
});

describe("healthSummary", () => {
  const check = (tone: "success" | "warning" | "danger" | "neutral") => ({
    key: tone,
    label: tone,
    tone,
    status: tone,
    to: "/",
  });

  it("is all good when nothing is amber or red", () => {
    expect(healthSummary([check("success"), check("neutral")])).toEqual({
      tone: "success",
      label: "All good",
    });
  });

  it("counts what needs attention, red when anything is red", () => {
    expect(healthSummary([check("warning"), check("success")]).label).toBe(
      "1 needs attention",
    );
    expect(healthSummary([check("warning"), check("danger")])).toEqual({
      tone: "danger",
      label: "2 need attention",
    });
  });

  it("calls open items recommended while the tenant is being set up", () => {
    expect(
      healthSummary([check("warning"), check("warning")], { settingUp: true }),
    ).toEqual({ tone: "neutral", label: "2 recommended" });
    // Something broken still says so.
    expect(
      healthSummary([check("warning"), check("danger")], { settingUp: true })
        .tone,
    ).toBe("danger");
  });
});
