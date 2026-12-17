import {
  TextInput,
  BooleanInput,
  SelectInput,
  TextArrayInput,
} from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { useWatch } from "react-hook-form";
import { SecretInput } from "@/common/SecretInput";
import { Strategy, isDatabaseConnectionStrategy } from "@/utils/Strategy";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { GoogleWorkspaceConfiguration } from "../google-workspace";
import { useTenantId } from "@/TenantContext";
import { SigningCertificatesInput } from "../saml/signing-certificates";
import { FieldsMapInput } from "../saml/fields-map-input";
import {
  connectionCallbackUrl,
  samlAcsUrl,
  samlSpMetadataUrl,
  useConnectionCallbackBases,
} from "../callback-url";

const isDbConnection = (strategy?: string) =>
  isDatabaseConnectionStrategy(strategy);

// Strategies that don't have a registered redirect handler in authhero's
// findHrdConnection eligibility check, so HRD can't route to them.
const NON_HRD_STRATEGIES = new Set<string>([
  Strategy.USERNAME_PASSWORD,
  Strategy.EMAIL,
  Strategy.SMS,
  Strategy.ADFS,
]);

const isHrdEligibleStrategy = (strategy?: string) =>
  !!strategy && !NON_HRD_STRATEGIES.has(strategy);

function ImportModeConfiguration() {
  const importMode = useWatch({ name: "options.import_mode" });
  if (!importMode) return null;
  return (
    <div className="flex flex-col gap-4 border-l-2 pl-4">
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-semibold">Upstream auth server</h4>
        <p className="text-sm text-muted-foreground">
          The OIDC server (Auth0, Cognito, …) passwords are checked against. The
          connection&apos;s name is sent as the <code>realm</code> in the
          password-realm grant.
        </p>
      </div>
      <FieldPair>
        <TextInput
          source="options.configuration.token_endpoint"
          label="Token endpoint"
          placeholder="https://example.auth0.com/oauth/token"
        />
        <TextInput
          source="options.configuration.userinfo_endpoint"
          label="Userinfo endpoint"
          placeholder="https://example.auth0.com/userinfo"
          helperText="Called after a successful sign-in to fill in the user's profile."
        />
      </FieldPair>
      <FieldPair>
        <TextInput source="options.configuration.client_id" label="Client ID" />
        <SecretInput
          source="options.configuration.client_secret"
          label="Client secret"
        />
      </FieldPair>
      <TextInput
        source="options.configuration.realm"
        label="Realm"
        placeholder="The connection name (default)"
        helperText="Optional. Overrides the realm sent in the password-realm grant."
      />
    </div>
  );
}

const SAML_BINDING_HTTP_REDIRECT =
  "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
const SAML_BINDING_HTTP_POST = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";

/** The redirect_uri the provider sees, to register there. */
function CallbackUrlDetails() {
  const override = useWatch({ name: "options.callback_url" }) as
    | string
    | undefined;
  const { base, customDomainBase } = useConnectionCallbackBases();
  return (
    <div className="text-sm">
      <div className="font-medium">Callback URL</div>
      <code className="block break-all text-muted-foreground">
        {connectionCallbackUrl(base, override)}
      </code>
      {!override && customDomainBase && (
        <>
          <div className="mt-2 font-medium">
            Callback URL for logins on the custom domain
          </div>
          <code className="block break-all text-muted-foreground">
            {connectionCallbackUrl(customDomainBase, null)}
          </code>
        </>
      )}
      <p className="mt-1 text-muted-foreground">
        Register {customDomainBase && !override ? "these" : "this"} as a
        redirect URI at the provider. The callback stays on the host a login
        starts on: a login on one of the tenant&apos;s custom domains calls back
        there, any other login on the host above. Adding a custom domain or
        changing the primary one doesn&apos;t change it; register the new
        domain&apos;s callback before logins start there, or set a callback URL
        override.
      </p>
    </div>
  );
}

function SamlServiceProviderDetails() {
  const tenantId = useTenantId();
  const name = useWatch({ name: "name" }) as string | undefined;
  const entityId = useWatch({ name: "options.entityId" }) as string | undefined;
  // The ACS URL override is sent to the IdP verbatim, so register that.
  const acsOverride = useWatch({ name: "options.callback_url" }) as
    | string
    | undefined;
  const { base, customDomainBase } = useConnectionCallbackBases();
  const spEntityId =
    entityId || `urn:auth0:${tenantId ?? "{tenant}"}:${name || "{connection}"}`;

  const rows: { label: string; value: string }[] = [
    {
      label: "Assertion consumer service (ACS) URL",
      value: samlAcsUrl(base, name, acsOverride),
    },
    ...(customDomainBase && !acsOverride
      ? [
          {
            label: "ACS URL for logins on the custom domain",
            value: samlAcsUrl(customDomainBase, name, null),
          },
        ]
      : []),
    { label: "Entity ID (audience)", value: spEntityId },
    {
      label: "SP metadata URL",
      value: samlSpMetadataUrl(base, name),
    },
  ];

  return (
    <Card className="mt-2 bg-muted/40 shadow-none">
      <CardHeader>
        <CardTitle>Service provider details</CardTitle>
        <CardDescription>
          Register these at the identity provider. The ACS URL stays on the host
          a login starts on: a login on one of the tenant&apos;s custom domains
          uses that domain, any other the host this admin reaches the tenant on.
          The SP metadata lists every one of them. The IdP must sign its
          responses or assertions; encrypted assertions are not supported.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {rows.map((row) => (
          <div key={row.label}>
            <div className="font-medium">{row.label}</div>
            <code className="block break-all text-muted-foreground">
              {row.value}
            </code>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SamlConfiguration() {
  const tenantId = useTenantId();
  const name = useWatch({ name: "name" }) as string | undefined;
  return (
    <>
      <SamlServiceProviderDetails />
      <TextInput
        source="options.metadataUrl"
        label="IdP metadata URL"
        helperText="On save, the sign-in URL, sign-out URL, signing certificate and IdP entity ID are read from the identity provider's metadata."
      />
      <TextInput
        source="options.metadataXml"
        label="IdP metadata XML"
        multiline
        rows={4}
        helperText="Or paste the identity provider's metadata XML."
      />
      <TextInput
        source="options.signInEndpoint"
        label="Sign in URL"
        helperText="The identity provider's single sign-on (SSO) URL."
      />
      <TextInput
        source="options.signOutEndpoint"
        label="Sign out URL"
        helperText="Optional. The identity provider's single logout URL."
      />
      <SigningCertificatesInput />
      <TextInput
        source="options.issuer"
        label="IdP entity ID"
        helperText="Optional. When set, the assertion's Issuer must match it."
      />
      <SelectInput
        source="options.protocolBinding"
        label="Request binding"
        helperText="How the authentication request is sent to the identity provider."
        defaultValue={SAML_BINDING_HTTP_REDIRECT}
        choices={[
          { id: SAML_BINDING_HTTP_REDIRECT, name: "HTTP-Redirect" },
          { id: SAML_BINDING_HTTP_POST, name: "HTTP-POST" },
        ]}
      />
      <BooleanInput
        source="options.signSAMLRequest"
        label="Sign requests"
        helperText="Sign authentication requests with the tenant's SAML key (HTTP-Redirect binding only). The SP metadata then includes the certificate."
      />
      <SelectInput
        source="options.signatureAlgorithm"
        label="Request signature algorithm"
        defaultValue="rsa-sha256"
        choices={[
          { id: "rsa-sha256", name: "RSA-SHA256" },
          { id: "rsa-sha1", name: "RSA-SHA1" },
        ]}
      />
      <TextInput
        source="options.user_id_attribute"
        label="User ID attribute"
        helperText="Optional. The SAML attribute holding the user id. Defaults to the Attribute Mapping's user_id, else the NameID. With SCIM provisioning on, its User ID attribute must carry the same value, or a login creates a second user."
      />
      <FieldsMapInput />
      <TextInput
        source="options.entityId"
        label="SP entity ID override"
        placeholder={`urn:auth0:${tenantId ?? "{tenant}"}:${name || "{connection}"} (default)`}
        helperText="Optional. The default follows Auth0."
      />
      <TextInput
        source="options.callback_url"
        label="ACS URL override"
        helperText="Optional. Pin the ACS URL sent to the identity provider instead of the default on the tenant's own host."
      />
    </>
  );
}

export function DetailsTab() {
  const strategy = useWatch({ name: "strategy" }) as string | undefined;
  const isDb = isDbConnection(strategy);
  const isSaml = strategy === Strategy.SAMLP;
  const isOAuthLike =
    strategy === "oauth2" || strategy === "oidc" || strategy === "okta";

  return (
    <FormSections>
      <FormSection title="Connection">
        <FieldPair>
          {/* Users are tied to their connection by its name. */}
          <TextInput
            source="name"
            readOnly={[
              Strategy.SAMLP,
              Strategy.OIDC,
              Strategy.OKTA,
              Strategy.OAUTH2,
              Strategy.GOOGLE_APPS,
            ].some((it) => it === strategy)}
          />
          <TextInput
            source="display_name"
            label="Display name"
            helperText="Shown on the login button. Optional."
          />
        </FieldPair>
      </FormSection>

      {isSaml && (
        <FormSection
          title="SAML identity provider"
          description="The identity provider users sign in with, and what this service provider tells it."
        >
          <SamlConfiguration />
        </FormSection>
      )}

      {!isDb && !isSaml && (
        <FormSection
          title={
            strategy === Strategy.SMS ? "SMS provider" : "Identity provider"
          }
          description={
            strategy === Strategy.SMS
              ? "The service that sends the sign-in codes."
              : "The credentials and endpoints of the provider users sign in with."
          }
        >
          <FieldPair>
            <TextInput source="options.client_id" label="Client ID" />
            <SecretInput source="options.client_secret" label="Client secret" />
          </FieldPair>
          <CallbackUrlDetails />
          <TextInput
            source="options.callback_url"
            label="Callback URL override"
            helperText="Optional. Pins the redirect_uri sent to the provider instead of the default above. Must be registered as a redirect URI at the provider."
          />

          {strategy === Strategy.GOOGLE_APPS && (
            <GoogleWorkspaceConfiguration />
          )}

          {strategy === "apple" && (
            <>
              <FieldPair>
                <TextInput source="options.kid" label="Key ID" />
                <TextInput source="options.team_id" label="Team ID" />
              </FieldPair>
              <SecretInput source="options.app_secret" label="App secret" />
              <FieldPair>
                <TextInput source="options.realms" label="Realms" />
                <TextInput source="options.scope" label="Scope" />
              </FieldPair>
            </>
          )}

          {strategy === "github" && (
            <TextInput
              source="options.scope"
              label="Scope"
              placeholder="user:email read:user"
              helperText="Space-separated scopes."
            />
          )}

          {strategy === "windowslive" && (
            <TextInput
              source="options.scope"
              label="Scope"
              placeholder="openid profile email"
              helperText="Space-separated scopes."
            />
          )}

          {strategy === "waad" && (
            <>
              <TextInput
                source="options.realms"
                label="Realms"
                placeholder="contoso.com"
                helperText="Recommended: the directory (tenant) ID or a domain verified in the directory. Only then can a sign-in find an existing user of this connection by email. Left empty, 'organizations' or 'common': any work account can sign in, users are matched by their Microsoft ID only, and emails are stored as unverified."
              />
              <TextInput
                source="options.scope"
                label="Scope"
                placeholder="openid profile email"
                helperText="Space-separated scopes."
              />
            </>
          )}

          {(strategy === "oidc" || strategy === "okta") && (
            <SelectInput
              source="options.token_endpoint_auth_method"
              label="Token endpoint auth method"
              helperText="How client credentials are sent to the token endpoint. Use client_secret_post for providers that reject HTTP Basic, such as JumpCloud."
              defaultValue="client_secret_basic"
              choices={[
                { id: "client_secret_basic", name: "Client Secret Basic" },
                { id: "client_secret_post", name: "Client Secret Post" },
              ]}
            />
          )}

          {isOAuthLike && (
            <>
              <FieldPair>
                <SelectInput
                  source="response_type"
                  label="Response type"
                  choices={[
                    { id: "code", name: "Code" },
                    { id: "code id_token", name: "Code ID-token" },
                  ]}
                />
                <SelectInput
                  source="response_mode"
                  label="Response mode"
                  choices={[
                    { id: "query", name: "Query" },
                    { id: "fragment", name: "Fragment" },
                    { id: "web_message", name: "Web Message" },
                    { id: "form_post", name: "Form Post" },
                  ]}
                />
              </FieldPair>
              <TextInput
                source="options.scope"
                label="Scope"
                placeholder="openid profile email"
              />
              <FieldPair>
                <TextInput
                  source="options.authorization_endpoint"
                  label="Authorization endpoint"
                />
                <TextInput
                  source="options.token_endpoint"
                  label="Token endpoint"
                />
              </FieldPair>
              <FieldPair>
                <TextInput
                  source="options.userinfo_endpoint"
                  label="Userinfo endpoint"
                />
                <TextInput source="options.icon_url" label="Icon URL" />
              </FieldPair>
            </>
          )}

          {strategy === Strategy.SMS && (
            <>
              <FieldPair>
                <TextInput
                  source="options.twilio_sid"
                  label="Twilio account ID"
                />
                <SecretInput
                  source="options.twilio_token"
                  label="Twilio token"
                />
              </FieldPair>
              <TextInput source="options.from" label="From" />
            </>
          )}
        </FormSection>
      )}

      <FormSection
        title="Users"
        description="Who can sign up through this connection, and how their profiles are kept."
      >
        {!isDb && strategy !== Strategy.SMS && (
          <SelectInput
            source="options.set_user_root_attributes"
            label="Set user root attributes"
            helperText="When profile data from this connection updates the user's attributes."
            defaultValue="on_each_login"
            choices={[
              { id: "on_each_login", name: "On Each Login" },
              { id: "on_first_login", name: "On First Login" },
              { id: "never_on_login", name: "Never On Login" },
            ]}
          />
        )}

        {isHrdEligibleStrategy(strategy) && (
          <>
            <TextArrayInput
              source="options.domain_aliases"
              label="Domain aliases"
              placeholder="Type a domain, e.g. acme.com, and press Enter"
              helperText="Email domains routed to this connection via Home Realm Discovery."
            />
            <BooleanInput
              source="options.hrd_skip_plus_addresses"
              label="Skip HRD for plus-addresses"
              helperText="Emails like user+stuff@domain skip Home Realm Discovery and continue in the application's normal email flow. An active Google Workspace requirement still takes precedence."
            />
          </>
        )}

        <BooleanInput
          source="options.disable_signup"
          label="Disable sign ups"
          helperText="New users can't sign up through this connection."
        />

        {isDb && (
          <>
            <BooleanInput
              source="options.disable_self_service_change_password"
              label="Disable self-service change password"
              helperText="Hide the Forgot password link and reject /dbconnections/change_password for this connection."
            />
            <BooleanInput
              source="options.non_interactive"
              label="Non-Interactive"
              helperText="Users are created only by custom token exchange, actions and the Management API, and sign in through session transfer. The connection is never offered for password login, sign-up or password reset, even when enabled on an application."
            />
            <BooleanInput
              source="options.brute_force_protection"
              label="Brute force protection"
            />
          </>
        )}
      </FormSection>

      {isDb && (
        <FormSection
          title="Import users"
          description="Move users over from another auth server as they sign in."
        >
          <BooleanInput
            source="options.import_mode"
            label="Import mode"
            helperText="On an unknown password, try the upstream auth server below. On success the user and password are copied here. The upstream client must allow the password grant."
          />
          <ImportModeConfiguration />
        </FormSection>
      )}
    </FormSections>
  );
}
