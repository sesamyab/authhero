/**
 * Just enough X.509 reading to show when a SAML signing certificate expires:
 * the validity period and the subject's common name. The server does the real
 * validation on save; this never decides whether a certificate is trusted.
 */
export interface CertificateInfo {
  notBefore: Date;
  notAfter: Date;
  commonName?: string;
}

interface Tlv {
  tag: number;
  start: number;
  end: number;
}

function readTlv(bytes: Uint8Array, offset: number): Tlv | null {
  if (offset + 2 > bytes.length) return null;
  const tag = bytes[offset]!;
  let length = bytes[offset + 1]!;
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || start + count > bytes.length) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[start + i]!;
    start += count;
  }
  const end = start + length;
  return end > bytes.length ? null : { tag, start, end };
}

function children(bytes: Uint8Array, parent: Tlv): Tlv[] {
  const items: Tlv[] = [];
  let offset = parent.start;
  while (offset < parent.end) {
    const item = readTlv(bytes, offset);
    if (!item) return [];
    items.push(item);
    offset = item.end;
  }
  return items;
}

function text(bytes: Uint8Array, tlv: Tlv): string {
  return new TextDecoder().decode(bytes.subarray(tlv.start, tlv.end));
}

function readTime(bytes: Uint8Array, tlv: Tlv): Date | null {
  const value = text(bytes, tlv);
  // UTCTime YYMMDDHHMM[SS]Z, GeneralizedTime YYYYMMDDHHMM[SS]Z.
  const match =
    tlv.tag === 0x17
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(value)
      : tlv.tag === 0x18
        ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(value)
        : null;
  if (!match) return null;
  let year = Number(match[1]);
  if (tlv.tag === 0x17) year += year < 50 ? 2000 : 1900;
  const date = new Date(
    Date.UTC(
      year,
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6] ?? 0),
    ),
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

const COMMON_NAME_OID = [0x55, 0x04, 0x03];

function readCommonName(bytes: Uint8Array, subject: Tlv): string | undefined {
  // Name ::= SEQUENCE OF SET OF SEQUENCE { type OID, value ANY }
  for (const set of children(bytes, subject)) {
    for (const pair of children(bytes, set)) {
      const [type, value] = children(bytes, pair);
      if (!type || !value || type.tag !== 0x06) continue;
      const oid = bytes.subarray(type.start, type.end);
      if (
        oid.length === COMMON_NAME_OID.length &&
        COMMON_NAME_OID.every((b, i) => oid[i] === b)
      ) {
        return text(bytes, value);
      }
    }
  }
  return undefined;
}

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

const PEM_BODY =
  /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/;

/**
 * The DER bytes of a certificate in any form the server accepts: PEM, bare
 * base64 DER, or base64 of the PEM (the form Auth0 documents).
 */
export function certificateDer(input: string): Uint8Array | null {
  const pem = PEM_BODY.exec(input);
  const body = (pem ? pem[1]! : input).replace(/\s+/g, "");
  if (!body) return null;
  const bytes = base64ToBytes(body);
  if (!bytes) return null;
  if (!pem) {
    const decoded = new TextDecoder().decode(bytes);
    if (decoded.includes("-----BEGIN CERTIFICATE-----")) {
      return certificateDer(decoded);
    }
  }
  return bytes;
}

export function readCertificateInfo(input: string): CertificateInfo | null {
  const der = certificateDer(input);
  if (!der) return null;
  const certificate = readTlv(der, 0);
  if (!certificate || certificate.tag !== 0x30) return null;
  const [tbs] = children(der, certificate);
  if (!tbs || tbs.tag !== 0x30) return null;
  const fields = children(der, tbs);
  // An explicit [0] version comes first when present.
  const rest = fields[0]?.tag === 0xa0 ? fields.slice(1) : fields;
  // serialNumber, signature, issuer, validity, subject
  const validity = rest[3];
  const subject = rest[4];
  if (!validity || validity.tag !== 0x30) return null;
  const [notBeforeTlv, notAfterTlv] = children(der, validity);
  if (!notBeforeTlv || !notAfterTlv) return null;
  const notBefore = readTime(der, notBeforeTlv);
  const notAfter = readTime(der, notAfterTlv);
  if (!notBefore || !notAfter) return null;
  return {
    notBefore,
    notAfter,
    commonName:
      subject?.tag === 0x30 ? readCommonName(der, subject) : undefined,
  };
}
