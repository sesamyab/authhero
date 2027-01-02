import { describe, expect, it } from "vitest";
import * as x509 from "@peculiar/x509";
import { createSamlResponse } from "../src/helpers";
import { LocalSamlSigner } from "../src/signers/local";
import { LocalSamlVerifier } from "../src/verifiers/local";

const params = {
  issuer: "https://idp.example.com/",
  audience: "https://sp.example.com/metadata",
  destination: "https://sp.example.com/acs",
  userId: "user-1",
  email: "test@example.com",
  sessionIndex: "session-1",
  inResponseTo: "_request-1",
  encode: false,
};

async function createSignature() {
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 2048,
  };
  const keys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=idp",
    signingAlgorithm: alg,
    keys,
  });
  const pkcs8 = Buffer.from(
    await crypto.subtle.exportKey("pkcs8", keys.privateKey),
  ).toString("base64");
  return {
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`,
    cert: cert.toString("pem"),
    kid: "kid",
  };
}

describe("createSamlResponse signing", () => {
  it("signs an assertion that verifies, and only with the right certificate", async () => {
    const signature = await createSignature();
    const xml = await createSamlResponse(
      { ...params, signature },
      new LocalSamlSigner(),
    );

    const verifier = new LocalSamlVerifier();
    const signed = await verifier.verifySignedReferences(xml, [signature.cert]);
    expect(signed).toHaveLength(1);
    expect(signed[0]).toContain("test@example.com");

    await expect(
      verifier.verifySignedReferences(xml, [(await createSignature()).cert]),
    ).rejects.toThrow(/did not validate/);
    await expect(
      verifier.verifySignedReferences(
        xml.replaceAll("test@example.com", "other@example.com"),
        [signature.cert],
      ),
    ).rejects.toThrow();
  });

  it("throws when a key is given without a signer", async () => {
    await expect(
      createSamlResponse({
        ...params,
        signature: { privateKeyPem: "KEY", cert: "CERT", kid: "kid" },
      }),
    ).rejects.toThrow(/without a SAML signer/);
  });

  it("throws when a signer is given without a key", async () => {
    await expect(
      createSamlResponse(params, new LocalSamlSigner()),
    ).rejects.toThrow(/without a signature key/);
  });
});
