import { useNotify, useRecordContext } from "ra-core";
import { useWatch } from "react-hook-form";
import { AlertTriangle, Copy } from "lucide-react";
import { BooleanInput, TextInput } from "@/components/admin";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface GoogleWorkspaceConnectionRecord {
  id: string;
  name: string;
  strategy: string;
  /** Response only: the link for the customer's Google administrator. */
  provisioning_ticket_url?: string;
}

/** Fields that are needed, or can only be set, when the connection is created. */
export function GoogleWorkspaceCreateFields() {
  return (
    <>
      <TextInput
        source="options.domain"
        label="Google Workspace Domain"
        required
        helperText="Only accounts of this domain can sign in (e.g. acme.com)"
      />
      <BooleanInput
        source="options.map_user_id_to_id"
        label="Use Google's User Id"
        defaultValue={true}
        helperText="Recommended. User ids are built from Google's stable id instead of the email address, which can change. Turn it off only to keep the ids of users who are migrated from Auth0 with its default setting. Can't be changed later."
      />
    </>
  );
}

function SetupLink({ url }: { url: string }) {
  const notify = useNotify();
  return (
    <Card className="mt-2">
      <CardHeader>
        <CardTitle>Administrator Setup</CardTitle>
        <CardDescription>
          Send this link to an administrator of the customer&apos;s Google
          Workspace. They sign in and allow read access to the directory. Save
          your changes first. The setup has to be repeated when the domain, the
          client or the enabled APIs change.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-2">
        <code className="block break-all text-sm text-muted-foreground">
          {url}
        </code>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Copy setup link"
          onClick={() => {
            navigator.clipboard
              .writeText(url)
              .then(() => notify("Copied to clipboard", { type: "success" }))
              .catch(() =>
                notify("Failed to copy to clipboard", { type: "warning" }),
              );
          }}
        >
          <Copy className="h-4 w-4" />
        </Button>
      </CardContent>
    </Card>
  );
}

/** Sign-in and sync both write the profile unless sign-in is told not to. */
export function RootAttributesWarning() {
  const options: unknown = useWatch({ name: "options" });
  const { api_enable_users, set_user_root_attributes } = Object(options);
  if (!api_enable_users || set_user_root_attributes === "never_on_login") {
    return null;
  }
  return (
    <Alert>
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle>Set User Root Attributes should be Never On Login</AlertTitle>
      <AlertDescription>
        Otherwise each sign-in overwrites the profile that directory sync has
        written.
      </AlertDescription>
    </Alert>
  );
}

export function GoogleWorkspaceConfiguration() {
  const record = useRecordContext<GoogleWorkspaceConnectionRecord>();
  const usersEnabled: unknown = useWatch({ name: "options.api_enable_users" });
  return (
    <>
      <TextInput
        source="options.domain"
        label="Google Workspace Domain"
        required
        helperText="Only accounts of this domain, and of the domain aliases below, can sign in and are synchronized"
      />
      <BooleanInput
        source="options.map_user_id_to_id"
        label="Use Google's User Id"
        disabled
        helperText="Chosen when the connection was created"
      />
      <BooleanInput
        source="options.api_enable_users"
        label="Enable Users API"
        helperText="Ask the administrator for read access to the directory's users. Needed for directory sync."
      />
      <BooleanInput
        source="options.api_enable_groups"
        label="Enable Groups API"
        disabled={!usersEnabled}
        helperText="Also ask for read access to groups and their members. Needs the Users API."
      />
      {!!usersEnabled && record?.provisioning_ticket_url && (
        <SetupLink url={record.provisioning_ticket_url} />
      )}
      <RootAttributesWarning />
    </>
  );
}
