import { SimpleForm } from "@/components/SimpleForm";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { DetailsTab } from "./tabs/details-tab";
import { SsoTab } from "./tabs/sso-tab";
import { ClientGrantsTab } from "./tabs/client-grants-tab";
import { ConnectionsTab } from "./tabs/connections-tab";
import { OrganizationsTab } from "./tabs/organizations-tab";
import { AdvancedTab } from "./tabs/advanced-tab";
import { RefreshTokensTab } from "./tabs/refresh-tokens-tab";
import { SessionTransferTab } from "./tabs/session-transfer-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { CimdBanner } from "./cimd";
import { ClientLoginButton } from "./login-button";
import { ConfirmDeleteButton } from "@/components/ConfirmDeleteButton";
import { useClientShape } from "./use-client-shape";
import { useRecordContext } from "ra-core";
import { Badge } from "@/components/ui/badge";
import {
  DeveloperAccessTab,
  isInvitedClient,
} from "./developer-access/developer-access-tab";
import { Edit } from "@/components/ResourcePage";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Drop top-level/legacy `disable_sign_ups` (now on connection.options.disable_signup)
// and strip null values from refresh_token.* so cleared NumberInputs don't
// round-trip null into .optional() schema fields.
export function transformClient(data: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...data };

  if (isPlainObject(out.client_metadata)) {
    const stringified: Record<string, string> = {};
    for (const [k, v] of Object.entries(out.client_metadata)) {
      // `universal_login_version` picked /u or /u2 and was removed with /u.
      if (k === "disable_sign_ups" || k === "universal_login_version") continue;
      // A cleared legal link falls back to the tenant default.
      if ((k === "tos_uri" || k === "policy_uri") && (v === "" || v == null))
        continue;
      if (typeof v === "boolean") stringified[k] = v ? "true" : "false";
      else if (v != null) stringified[k] = String(v);
    }
    out.client_metadata = stringified;
  }
  if ("disable_sign_ups" in out) delete out.disable_sign_ups;

  // An empty secret input means "keep the stored secret". That includes a
  // secret the API did not return because the token lacks read:client_keys.
  if (
    out.client_secret == null ||
    (typeof out.client_secret === "string" && out.client_secret.trim() === "")
  ) {
    delete out.client_secret;
  }

  if (isPlainObject(out.refresh_token)) {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.refresh_token)) {
      if (v !== null) cleaned[k] = v;
    }
    out.refresh_token = cleaned;
  }

  return out;
}

// Tabs that don't apply to the application type are hidden, e.g. a
// Machine-to-Machine client has no connections, organizations, refresh tokens
// or session transfer, and only clients with Client Credentials have client
// grants.
function ClientTabs() {
  const shape = useClientShape();
  const availableTabs = [
    "details",
    ...(shape.showSso ? ["sso"] : []),
    ...(shape.showClientGrants ? ["grants"] : []),
    ...(shape.isInteractive ? ["connections", "organizations"] : []),
    "advanced",
    ...(shape.isInteractive
      ? ["refresh", "session-transfer", "developer-access"]
      : []),
    "raw",
  ];
  return (
    <UrlTabs
      defaultValue="details"
      availableValues={availableTabs}
      className="w-full"
    >
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        {shape.showSso && <TabsTrigger value="sso">SSO</TabsTrigger>}
        {shape.showClientGrants && (
          <TabsTrigger value="grants">Client grants</TabsTrigger>
        )}
        {shape.isInteractive && (
          <>
            <TabsTrigger value="connections">Connections</TabsTrigger>
            <TabsTrigger value="organizations">Organizations</TabsTrigger>
          </>
        )}
        <TabsTrigger value="advanced">Advanced</TabsTrigger>
        {shape.isInteractive && (
          <>
            <TabsTrigger value="refresh">Refresh tokens</TabsTrigger>
            <TabsTrigger value="session-transfer">Session transfer</TabsTrigger>
            <TabsTrigger value="developer-access">Developer access</TabsTrigger>
          </>
        )}
        <TabsTrigger value="raw">Raw JSON</TabsTrigger>
      </TabsList>
      <TabsContent value="details" className="mt-4">
        <DetailsTab />
      </TabsContent>
      {shape.showSso && (
        <TabsContent value="sso" className="mt-4">
          <SsoTab />
        </TabsContent>
      )}
      {shape.showClientGrants && (
        <TabsContent value="grants" className="mt-4">
          <ClientGrantsTab />
        </TabsContent>
      )}
      {shape.isInteractive && (
        <>
          <TabsContent value="connections" className="mt-4">
            <ConnectionsTab />
          </TabsContent>
          <TabsContent value="organizations" className="mt-4">
            <OrganizationsTab />
          </TabsContent>
        </>
      )}
      <TabsContent value="advanced" className="mt-4">
        <AdvancedTab />
      </TabsContent>
      {shape.isInteractive && (
        <>
          <TabsContent value="refresh" className="mt-4">
            <RefreshTokensTab />
          </TabsContent>
          <TabsContent value="session-transfer" className="mt-4">
            <SessionTransferTab />
          </TabsContent>
          <TabsContent value="developer-access" className="mt-4">
            <DeveloperAccessTab />
          </TabsContent>
        </>
      )}
      <TabsContent value="raw" className="mt-4">
        <RawJsonTab />
      </TabsContent>
    </UrlTabs>
  );
}

function InvitedBadge() {
  const record = useRecordContext();
  return isInvitedClient(record) ? (
    <Badge variant="secondary">Registered by invite</Badge>
  ) : null;
}

export function ClientEdit() {
  return (
    <Edit
      meta={{ idLabel: "Client ID" }}
      transform={transformClient as never}
      actions={
        <div className="flex justify-end items-center gap-2">
          <InvitedBadge />
          <ClientLoginButton />
          <ConfirmDeleteButton />
        </div>
      }
    >
      <SimpleForm>
        <CimdBanner />
        <ClientTabs />
      </SimpleForm>
    </Edit>
  );
}
