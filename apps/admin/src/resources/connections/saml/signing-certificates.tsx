import { useSimpleFormIteratorItem, useWrappedSource } from "ra-core";
import { useWatch } from "react-hook-form";
import {
  AddItemButton,
  ArrayInput,
  RemoveItemButton,
  SimpleFormIterator,
  TextInput,
} from "@/components/admin";
import { Badge } from "@/components/ui/badge";
import { readCertificateInfo } from "./certificate-info";
import { StatusBadge } from "@/components/StatusBadge";

const DAY_MS = 24 * 60 * 60 * 1000;
const SOON_DAYS = 30;

function formatDay(date: Date): string {
  return date.toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** When a certificate expires, read from the certificate itself. */
export function CertificateStatus({
  value,
  now = new Date(),
}: {
  value: unknown;
  now?: Date;
}) {
  if (typeof value !== "string" || !value.trim()) return null;
  const info = readCertificateInfo(value);
  if (!info) {
    return (
      <p className="text-sm text-destructive">
        Not a readable X.509 certificate. Saving will fail.
      </p>
    );
  }
  const daysLeft = Math.floor(
    (info.notAfter.getTime() - now.getTime()) / DAY_MS,
  );
  return (
    <p
      className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
      data-testid="certificate-status"
    >
      {info.commonName && <span>CN={info.commonName}</span>}
      <span>
        Valid {formatDay(info.notBefore)} – {formatDay(info.notAfter)}
      </span>
      {info.notAfter.getTime() < now.getTime() ? (
        <StatusBadge tone="danger">Expired</StatusBadge>
      ) : info.notBefore.getTime() > now.getTime() ? (
        <Badge variant="secondary">Not yet valid</Badge>
      ) : daysLeft < SOON_DAYS ? (
        <StatusBadge tone="danger">
          Expires in {daysLeft} {daysLeft === 1 ? "day" : "days"}
        </StatusBadge>
      ) : null}
    </p>
  );
}

/** A multiline certificate input with its expiry under it. */
function CertificateInput({
  source,
  label,
  ariaLabel,
  helperText,
}: {
  source: string;
  label: string | false;
  ariaLabel?: string;
  helperText?: string;
}) {
  const name = useWrappedSource(source);
  const value: unknown = useWatch({ name });
  return (
    <div className="flex w-full flex-col gap-1">
      <TextInput
        source={source}
        label={label}
        aria-label={ariaLabel}
        multiline
        rows={4}
        helperText={helperText}
        inputClassName="font-mono text-xs"
      />
      <CertificateStatus value={value} />
    </div>
  );
}

/** One row of the additional certificates, named by its position. */
function AdditionalCertificateInput() {
  const { index } = useSimpleFormIteratorItem();
  return (
    <CertificateInput
      source=""
      label={false}
      ariaLabel={`Additional signing certificate ${index + 1}`}
    />
  );
}

function RemoveCertificateButton() {
  const { index } = useSimpleFormIteratorItem();
  return (
    <RemoveItemButton
      aria-label={`Remove additional signing certificate ${index + 1}`}
    />
  );
}

/**
 * The IdP certificates SAML responses may be signed with: `signingCert`, and
 * `signingCerts` for further ones, e.g. the next certificate while the IdP
 * rotates. A response signed with any of them is accepted.
 */
export function SigningCertificatesInput() {
  return (
    <div className="flex flex-col gap-4">
      <CertificateInput
        source="options.signingCert"
        label="Signing certificate"
        helperText="The identity provider's X.509 signing certificate (PEM or base64). Responses must be signed with it or with one of the additional certificates below."
      />
      <ArrayInput
        source="options.signingCerts"
        label="Additional signing certificates"
        helperText="Optional. Further trusted certificates, e.g. the IdP's next certificate during a rotation; remove the old one when the rotation is done. When IdP metadata is set and read on save (because it changed, or the sign-in URL or signing certificate is empty), the certificates in the metadata replace both fields."
      >
        <SimpleFormIterator
          disableReordering
          disableClear
          addButton={<AddItemButton aria-label="Add a signing certificate" />}
          removeButton={<RemoveCertificateButton />}
        >
          <AdditionalCertificateInput />
        </SimpleFormIterator>
      </ArrayInput>
    </div>
  );
}
