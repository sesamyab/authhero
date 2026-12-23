---
title: Custom SAML Signers
description: Implement custom SAML signing logic using the SamlSigner interface. Examples for AWS KMS, Azure Key Vault, and HashiCorp Vault integration.
---

# Custom SAML Signers

This guide explains how to implement custom SAML signing logic by implementing the `SamlSigner` interface.

## The SamlSigner Interface

All SAML signers must implement the `SamlSigner` interface:

```typescript
interface SamlSigner {
  signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string>;
}
```

`signSAML` takes the unsigned SAML response and returns it signed:

- `xmlContent` - The unsigned XML
- `privateKey` - The tenant's SAML private key (PEM)
- `publicCert` - The tenant's SAML certificate (PEM)

AuthHero passes the tenant's current SAML signing key, and publishes its certificate in the IdP metadata. A signer that uses another key must sign with one whose certificate the service provider trusts. AuthHero does not check that the returned XML is signed.

## Basic Custom Signer

Here's a basic example of a custom signer:

```typescript
import type { SamlSigner } from "authhero";
import { init } from "authhero";

class MyCustomSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Your signing logic here
    const signedXml = await yourSigningFunction(
      xmlContent,
      privateKey,
      publicCert,
    );
    return signedXml;
  }
}

// Use it
const app = init({
  dataAdapter,
  samlSigner: new MyCustomSigner(),
});
```

## Example Implementations

### 1. AWS KMS Signer

Sign SAML responses using AWS Key Management Service:

```typescript
import { KMSClient, SignCommand } from "@aws-sdk/client-kms";
import type { SamlSigner } from "authhero";

class AwsKmsSigner implements SamlSigner {
  private kms: KMSClient;
  private keyId: string;

  constructor(keyId: string, region: string = "us-east-1") {
    this.kms = new KMSClient({ region });
    this.keyId = keyId;
  }

  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Parse XML and find the element to sign
    const elementToSign = this.extractElementToSign(xmlContent);

    // Create digest
    const digest = await this.createDigest(elementToSign);

    // Sign with KMS
    const command = new SignCommand({
      KeyId: this.keyId,
      Message: Buffer.from(digest),
      MessageType: "DIGEST",
      SigningAlgorithm: "RSASSA_PKCS1_V1_5_SHA_256",
    });

    const { Signature } = await this.kms.send(command);

    // Insert signature into XML
    return this.insertSignature(xmlContent, Signature);
  }

  private extractElementToSign(xml: string): string {
    // Implementation depends on your XML parsing library
    // Extract the element that needs to be signed
    return elementToSign;
  }

  private async createDigest(data: string): Promise<string> {
    // Create SHA-256 digest
    const encoder = new TextEncoder();
    const dataBuffer = encoder.encode(data);
    const hashBuffer = await crypto.subtle.digest("SHA-256", dataBuffer);
    return Buffer.from(hashBuffer).toString("base64");
  }

  private insertSignature(xml: string, signature: Uint8Array): string {
    // Insert the signature into the XML document
    // This depends on your XML manipulation library
    return signedXml;
  }
}

// Usage
const signer = new AwsKmsSigner("your-kms-key-id", "us-west-2");

const app = init({
  dataAdapter,
  samlSigner: signer,
});
```

### 2. Different Key per Application

`LocalSamlSigner` signs with the key and certificate it is given, so a wrapper can choose them. This one uses a separate key for some service providers, and the tenant's own key for the rest:

```typescript
import type { SamlSigner } from "authhero";
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";
import { XMLParser } from "fast-xml-parser";

interface SigningKey {
  privateKey: string; // PEM
  publicCert: string; // PEM
}

class MultiKeySigner implements SamlSigner {
  private signer = new LocalSamlSigner();

  // Keys by the response's Destination: the service provider's ACS URL
  constructor(private keys: Map<string, SigningKey>) {}

  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Parsed, not matched as text: "&" in the URL is escaped in the XML
    const parsed = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
    }).parse(xmlContent);
    const destination: string | undefined =
      parsed["samlp:Response"]?.["@_Destination"];
    const key = destination ? this.keys.get(destination) : undefined;

    return this.signer.signSAML(
      xmlContent,
      key?.privateKey ?? privateKey,
      key?.publicCert ?? publicCert,
    );
  }
}

const app = init({
  dataAdapter,
  samlSigner: new MultiKeySigner(
    new Map([
      ["https://sp.example.com/acs", { privateKey: spKey, publicCert: spCert }],
    ]),
  ),
});
```

The IdP metadata only contains the tenant's own certificates, so give the service provider the certificate of its key yourself. To rotate the tenant's own key you don't need a custom signer: see [Certificate lifecycle](./configuration.md#certificate-lifecycle).

## Best Practices

### 1. Error Handling

Always handle errors appropriately:

```typescript
class MySigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    try {
      return await this.performSigning(xmlContent, privateKey, publicCert);
    } catch (error) {
      // Log the error
      console.error("Signing failed:", error);

      // Optionally wrap with more context
      throw new Error(`SAML signing failed: ${error.message}`);
    }
  }
}
```

### 2. Validation

Validate inputs before processing:

```typescript
class ValidatingSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    if (!xmlContent || xmlContent.trim().length === 0) {
      throw new Error("XML cannot be empty");
    }

    if (!xmlContent.includes("<saml")) {
      throw new Error("Invalid SAML XML");
    }

    return await this.sign(xmlContent, privateKey, publicCert);
  }
}
```

### 3. Timeout Handling

Implement timeouts for external services:

```typescript
class TimeoutSigner implements SamlSigner {
  constructor(
    private innerSigner: SamlSigner,
    private timeoutMs: number = 5000,
  ) {}

  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    return Promise.race([
      this.innerSigner.signSAML(xmlContent, privateKey, publicCert),
      this.timeout(this.timeoutMs),
    ]);
  }

  private timeout(ms: number): Promise<never> {
    return new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Signing timeout")), ms);
    });
  }
}
```

### 4. Testing

Make your signers testable:

```typescript
class MockSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Return unsigned XML for testing
    return xmlContent.replace(
      "</samlp:Response>",
      "<ds:Signature>mock-signature</ds:Signature></samlp:Response>",
    );
  }
}

// In tests
const app = init({
  dataAdapter: mockAdapter,
  samlSigner: new MockSigner(),
});
```
