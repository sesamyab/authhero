import { describe, expect, it } from "vitest";
import { SECRET_MASK, maskSecretValue, maskSecrets } from "./maskSecrets";

const masked = (prefix: string) => `${prefix}${SECRET_MASK}`;

describe("maskSecretValue", () => {
  it("keeps the first 4 characters of a long value", () => {
    expect(maskSecretValue("abcdefgh")).toBe(masked("abcd"));
    expect(maskSecretValue("abcdefgh12345678")).toBe(masked("abcd"));
  });

  it("hides short values completely and leaves empty ones", () => {
    expect(maskSecretValue("abcdefg")).toBe(SECRET_MASK);
    expect(maskSecretValue("a")).toBe(SECRET_MASK);
    expect(maskSecretValue("")).toBe("");
  });
});

describe("maskSecrets", () => {
  it("masks a client's secrets and keeps the rest", () => {
    const client = {
      client_id: "client-id-123456",
      client_secret: "s3cr3t-value-123456",
      signing_keys: [{ cert: "CERTIFICATE", pkcs7: "private-material" }],
      refresh_token: { rotation_type: "rotating", leeway: 3 },
      token_endpoint_auth_method: "client_secret_basic",
    };

    expect(maskSecrets(client)).toEqual({
      client_id: "client-id-123456",
      client_secret: masked("s3cr"),
      signing_keys: [{ cert: "CERTIFICATE", pkcs7: masked("priv") }],
      refresh_token: { rotation_type: "rotating", leeway: 3 },
      token_endpoint_auth_method: "client_secret_basic",
    });
  });

  it("masks connection secrets but keeps hints and endpoints", () => {
    expect(
      maskSecrets({
        options: {
          client_secret: "abcdefghij",
          client_secret_hint: "3a9f••••••••",
          app_secret: "short",
          twilio_token: "twilio-token-value",
          admin_access_token: "admin-access",
          admin_refresh_token: "admin-refresh",
          token_endpoint: "https://idp.example.com/token",
          configuration: { client_secret: "upstream-secret" },
          passwordPolicy: "good",
          authentication_methods: { password: { enabled: true } },
        },
      }),
    ).toEqual({
      options: {
        client_secret: masked("abcd"),
        client_secret_hint: "3a9f••••••••",
        app_secret: SECRET_MASK,
        twilio_token: masked("twil"),
        admin_access_token: masked("admi"),
        admin_refresh_token: masked("admi"),
        token_endpoint: "https://idp.example.com/token",
        configuration: { client_secret: masked("upst") },
        passwordPolicy: "good",
        authentication_methods: { password: { enabled: true } },
      },
    });
  });

  it("masks provider credentials except the harmless ones", () => {
    expect(
      maskSecrets({
        credentials: {
          api_key: "key-123456789",
          accessKeyId: "AKIAEXAMPLE",
          secretAccessKey: "aws-secret-value",
          clientId: "azure-client-id",
          clientSecret: "azure-secret-value",
          connectionString: "endpoint=https://x;accesskey=y",
          smtp_host: "smtp.example.com",
          smtp_port: 587,
          smtp_pass: "hunter2",
          somethingUnknown: "unknown-credential",
        },
      }),
    ).toEqual({
      credentials: {
        api_key: masked("key-"),
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: masked("aws-"),
        clientId: "azure-client-id",
        clientSecret: masked("azur"),
        connectionString: masked("endp"),
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_pass: SECRET_MASK,
        somethingUnknown: masked("unkn"),
      },
    });
  });

  it("leaves client_credentials quota settings alone", () => {
    const quota = {
      token_quota: { client_credentials: { per_day: 100, enforce: true } },
    };

    expect(maskSecrets(quota)).toEqual(quota);
  });

  it("masks log stream sinks", () => {
    expect(
      maskSecrets({
        sink: {
          http_endpoint: "https://logs.example.com",
          http_authorization: "Bearer abcdef",
          http_custom_headers: [{ header: "X-Key", value: "header-value" }],
          aws_access_key_id: "AKIAEXAMPLE",
          aws_secret_access_key: "aws-secret-value",
          splunkToken: "splunk-token-value",
          datadogApiKey: "datadog-key-value",
          segmentWriteKey: "segment-key-value",
        },
      }),
    ).toEqual({
      sink: {
        http_endpoint: "https://logs.example.com",
        http_authorization: masked("Bear"),
        http_custom_headers: [{ header: "X-Key", value: masked("head") }],
        aws_access_key_id: "AKIAEXAMPLE",
        aws_secret_access_key: masked("aws-"),
        splunkToken: masked("splu"),
        datadogApiKey: masked("data"),
        segmentWriteKey: masked("segm"),
      },
    });
  });

  it("masks action secrets as a list or a map, keeping their names", () => {
    expect(
      maskSecrets({
        secrets: [{ name: "STRIPE", value: "sk_live_123456" }],
      }),
    ).toEqual({ secrets: [{ name: "STRIPE", value: masked("sk_l") }] });
    expect(
      maskSecrets({ secrets: { STRIPE: "sk_live_123456", name: "n-secret" } }),
    ).toEqual({
      secrets: { STRIPE: masked("sk_l"), name: masked("n-se") },
    });
  });

  it("masks signing secrets, user tokens and request headers", () => {
    expect(
      maskSecrets({
        signing_secret: "signing-secret-value",
        mfa: { twilio: { sid: "AC123", auth_token: "twilio-auth-token" } },
        identities: [
          {
            access_token: "access-token-value",
            access_token_secret: "token-secret-value",
            refresh_token: "refresh-token-value",
          },
        ],
        details: {
          request: {
            headers: { Authorization: "Bearer abc", "x-api-key": "k-123456" },
            body: { password: "correct horse", username: "a@example.com" },
          },
        },
      }),
    ).toEqual({
      signing_secret: masked("sign"),
      mfa: { twilio: { sid: "AC123", auth_token: masked("twil") } },
      identities: [
        {
          access_token: masked("acce"),
          access_token_secret: masked("toke"),
          refresh_token: masked("refr"),
        },
      ],
      details: {
        request: {
          headers: {
            Authorization: masked("Bear"),
            "x-api-key": masked("k-12"),
          },
          body: { password: masked("corr"), username: "a@example.com" },
        },
      },
    });
  });

  it("masks private keys by their content and JWK private members", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END-----";

    expect(
      maskSecrets({
        cert: pem,
        jwks: { keys: [{ kty: "RSA", n: "modulus-value", d: "private-d" }] },
      }),
    ).toEqual({
      cert: masked("----"),
      jwks: {
        keys: [{ kty: "RSA", n: "modulus-value", d: masked("priv") }],
      },
    });
  });

  it("keeps non-string values and does not modify the input", () => {
    const record = {
      client_secret: "s3cr3t-value",
      password: null,
      allow_refresh_token: true,
      created_at: new Date(0),
    };

    expect(maskSecrets([record])).toEqual([
      { ...record, client_secret: masked("s3cr") },
    ]);
    expect(record.client_secret).toBe("s3cr3t-value");
  });
});
