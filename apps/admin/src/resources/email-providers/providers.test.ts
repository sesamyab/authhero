import { describe, expect, it } from "vitest";
import {
  PROVIDER_CHOICES,
  getProviderChoices,
  transformEmailProvider,
} from "./providers";

describe("getProviderChoices", () => {
  it("lists the providers the server can send through", () => {
    expect(PROVIDER_CHOICES.map((c) => c.id)).toEqual([
      "mailgun",
      "resend",
      "postmark",
      "cloudflare",
      "custom",
    ]);
  });

  it("returns the list unchanged for a listed or missing name", () => {
    expect(getProviderChoices("cloudflare")).toBe(PROVIDER_CHOICES);
    expect(getProviderChoices(undefined)).toBe(PROVIDER_CHOICES);
  });

  it("adds an entry for a stored name that is not listed", () => {
    const choices = getProviderChoices("sendgrid");
    expect(choices.at(-1)).toEqual({
      id: "sendgrid",
      name: "sendgrid (not built in)",
    });
  });
});

describe("transformEmailProvider", () => {
  it("stores empty credentials for cloudflare, dropping old keys", () => {
    expect(
      transformEmailProvider({
        name: "cloudflare",
        enabled: true,
        credentials: { api_key: "key", domain: "mg.example.com" },
        default_from_address: "noreply@example.com",
      }),
    ).toEqual({
      name: "cloudflare",
      enabled: true,
      credentials: {},
      default_from_address: "noreply@example.com",
    });
  });

  it("keeps only the keys each provider accepts", () => {
    expect(
      transformEmailProvider({
        name: "mailgun",
        credentials: {
          api_key: "key",
          domain: "mg.example.com",
          region: "eu",
          smtp_host: "smtp.example.com",
        },
      }).credentials,
    ).toEqual({ api_key: "key", domain: "mg.example.com", region: "eu" });
    expect(
      transformEmailProvider({
        name: "resend",
        credentials: { api_key: "re_123", domain: "x" },
      }).credentials,
    ).toEqual({ api_key: "re_123" });
    expect(
      transformEmailProvider({
        name: "postmark",
        credentials: { api_key: "pm", region: "us" },
      }).credentials,
    ).toEqual({ api_key: "pm" });
  });

  it("keeps an unlisted provider's name and credentials as stored", () => {
    const data = {
      name: "sendgrid",
      credentials: { api_key: "SG.123" },
    };
    expect(transformEmailProvider(data)).toEqual(data);
  });

  it("keeps custom credentials as stored", () => {
    const data = { name: "custom", credentials: { anything: 1 } };
    expect(transformEmailProvider(data)).toEqual(data);
  });

  it("preserves the config-inheritance fields", () => {
    expect(
      transformEmailProvider({
        name: "cloudflare",
        credentials: {},
        scope: "shared",
        override: "fields",
        enforce: true,
      }),
    ).toMatchObject({ scope: "shared", override: "fields", enforce: true });
  });

  it("drops a cleared From address", () => {
    expect(
      transformEmailProvider({
        name: "cloudflare",
        credentials: {},
        default_from_address: null,
      }),
    ).not.toHaveProperty("default_from_address");
  });
});
