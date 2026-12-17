import { useRecordContext } from "ra-core";
import { TextArrayInput } from "@/components/admin";
import { FormSection } from "@/components/FormSection";
import { useClientShape } from "../use-client-shape";

const DOCS_URL = "https://docs.authhero.net/standards/backchannel-logout";

const isHttpsUrl = (value: unknown): boolean => {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
};

// The server only delivers logout tokens to https URLs, so anything else would
// be saved and then silently never called.
export function validateBackchannelLogoutUrls(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  const invalid = value.find((url) => !isHttpsUrl(url));
  return invalid === undefined
    ? undefined
    : `Must be an https:// URL: ${String(invalid)}`;
}

// Named and placed like Auth0's application setting. Auth0 also offers
// "Back-Channel Logout Initiators" here; AuthHero stores that object but does
// not apply it, so there is no control for it. A stored one is preserved,
// because the form keeps the rest of `oidc_logout` as it was loaded.
export function BackchannelLogoutSection() {
  const record = useRecordContext();
  const { isInteractive } = useClientShape();
  // Only clients that users log in through have sessions to end, but keep URLs
  // that are already registered visible on any client.
  const hasStoredUrls =
    (record?.oidc_logout?.backchannel_logout_urls?.length ?? 0) > 0;
  if (!isInteractive && !hasStoredUrls) return null;

  return (
    <FormSection
      title="OpenID Connect Back-Channel Logout"
      description={
        <>
          Tell this application&apos;s backend, server to server, that a
          user&apos;s session has ended.{" "}
          <a
            href={DOCS_URL}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4"
          >
            Learn more
          </a>
        </>
      }
    >
      <TextArrayInput
        source="oidc_logout.backchannel_logout_urls"
        label="Back-Channel Logout URI"
        placeholder="https://example.com/backchannel-logout"
        validate={validateBackchannelLogoutUrls}
        helperText="Receives a logout_token on logout, SAML single logout, and when a session is deleted or revoked through the Management API. Password changes, user deletion and session expiry don't send one. Must use https://; press Enter to add more than one."
      />
    </FormSection>
  );
}
