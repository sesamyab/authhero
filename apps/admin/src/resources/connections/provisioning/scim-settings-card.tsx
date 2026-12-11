import { useState } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { ScimMappingEntry } from "@authhero/adapter-interfaces";
import type {
  AuthHeroDataProvider,
  ScimConfigurationRecord,
  ScimDefaultMapping,
} from "@/auth0DataProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Strategy } from "@/utils/Strategy";
import { preventFormSubmit, writeErrorMessage } from "./scim-ui";

/** SCIM attributes an identity provider commonly sends as a stable id. */
const USER_ID_SUGGESTIONS = [
  "userName",
  "externalId",
  "emails[primary eq true].value",
];

interface MappingRow {
  key: number;
  scim: string;
  auth0: string;
}

function toRows(mapping: ScimMappingEntry[]): MappingRow[] {
  return mapping.map((entry, index) => ({ key: index, ...entry }));
}

function toMapping(rows: MappingRow[]): ScimMappingEntry[] {
  return rows
    .map((row) => ({ scim: row.scim.trim(), auth0: row.auth0.trim() }))
    .filter((row) => row.scim || row.auth0);
}

function sameMapping(a: ScimMappingEntry[], b: ScimMappingEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, i) => entry.scim === b[i]?.scim && entry.auth0 === b[i]?.auth0,
    )
  );
}

/** Where a SAML login on this connection takes the user id from. */
export function samlLoginUserIdSource(
  options: Record<string, unknown> | undefined,
): string {
  const attribute = options?.user_id_attribute;
  if (typeof attribute === "string" && attribute) {
    return `the ${attribute} attribute (User ID Attribute)`;
  }
  const fieldsMap = options?.fieldsMap;
  if (fieldsMap && typeof fieldsMap === "object" && "user_id" in fieldsMap) {
    const mapped: unknown = fieldsMap.user_id;
    const names = Array.isArray(mapped) ? mapped : [mapped];
    const shown = names.filter((n) => typeof n === "string" && n);
    if (shown.length) {
      return `${shown.join(" or ")} (Attribute Mapping user_id)`;
    }
  }
  return "the NameID";
}

export function ScimSettingsCard({
  connectionId,
  strategy,
  connectionOptions,
  configuration,
  defaults,
  readOnly,
  onSaved,
}: {
  connectionId: string;
  strategy: string | undefined;
  connectionOptions: Record<string, unknown> | undefined;
  configuration: ScimConfigurationRecord;
  defaults: ScimDefaultMapping | undefined;
  readOnly: boolean;
  onSaved: (configuration: ScimConfigurationRecord) => void;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const [userIdAttribute, setUserIdAttribute] = useState(
    configuration.user_id_attribute,
  );
  const [rows, setRows] = useState<MappingRow[]>(() =>
    toRows(configuration.mapping),
  );
  const [nextKey, setNextKey] = useState(configuration.mapping.length);
  const [saving, setSaving] = useState(false);

  const mapping = toMapping(rows);
  const incompleteRow = mapping.some((row) => !row.scim || !row.auth0);
  const attributeMissing = !userIdAttribute.trim();
  const dirty =
    userIdAttribute.trim() !== configuration.user_id_attribute ||
    !sameMapping(mapping, configuration.mapping);
  const attributeChanged =
    userIdAttribute.trim() !== configuration.user_id_attribute;

  const updateRow = (key: number, change: Partial<MappingRow>) =>
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );

  const addRow = () => {
    setRows((current) => [...current, { key: nextKey, scim: "", auth0: "" }]);
    setNextKey((key) => key + 1);
  };

  const resetToDefault = () => {
    if (!defaults) return;
    setUserIdAttribute(defaults.user_id_attribute);
    setRows(
      defaults.mapping.map((entry, index) => ({
        key: nextKey + index,
        ...entry,
      })),
    );
    setNextKey((key) => key + defaults.mapping.length);
  };

  const save = async () => {
    setSaving(true);
    try {
      const saved = await dataProvider.updateScimConfiguration(connectionId, {
        user_id_attribute: userIdAttribute.trim(),
        mapping,
      });
      notify("SCIM settings saved", { type: "success" });
      onSaved(saved);
    } catch (error) {
      notify(writeErrorMessage(error, "update:scim_config"), {
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const isSaml = strategy === Strategy.SAMLP;
  const isDefault =
    !!defaults &&
    userIdAttribute.trim() === defaults.user_id_attribute &&
    sameMapping(mapping, defaults.mapping);

  return (
    <Card>
      <CardHeader>
        <CardTitle>User identity and attributes</CardTitle>
        <CardDescription>
          How users sent by the identity provider become users of this
          connection.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Label htmlFor="scim-user-id-attribute">User ID attribute</Label>
          <Input
            id="scim-user-id-attribute"
            list="scim-user-id-attribute-suggestions"
            value={userIdAttribute}
            readOnly={readOnly}
            onChange={(event) => setUserIdAttribute(event.target.value)}
            onKeyDown={preventFormSubmit}
            aria-invalid={attributeMissing || undefined}
          />
          <datalist id="scim-user-id-attribute-suggestions">
            {USER_ID_SUGGESTIONS.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
          <div className="text-sm text-muted-foreground space-y-1">
            <p>
              The SCIM attribute whose value identifies the user. Choose one
              that never changes for a person.
              {defaults && (
                <>
                  {" "}
                  The server&apos;s default for this connection is{" "}
                  <code>{defaults.user_id_attribute}</code>.
                </>
              )}
            </p>
            {isSaml && (
              <p>
                For SAML, it must carry the same value the login uses as the
                user id, which is currently{" "}
                <strong>{samlLoginUserIdSource(connectionOptions)}</strong>{" "}
                (Details tab). If they differ, a user signing in gets a second
                account instead of the provisioned one.
              </p>
            )}
          </div>
          {attributeChanged && !readOnly && (
            <Alert>
              <AlertDescription>
                Changing this after users have been provisioned does not change
                their existing ids. Users created before and after the change
                are then identified differently, which can lead to duplicate
                users or conflicts. Change it before the first sync if you can.
              </AlertDescription>
            </Alert>
          )}
          {attributeMissing && (
            <p className="text-sm text-destructive">
              A user ID attribute is required.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label>Attribute mapping</Label>
          <p className="text-sm text-muted-foreground">
            SCIM attribute paths and the user fields they fill, applied when
            users are provisioned and when they are read back. Attributes that
            are not listed are ignored. User fields are root profile fields or
            paths in <code>app_metadata</code> or <code>user_metadata</code>;
            the mapping is checked when you save.
          </p>
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-[1fr_1fr_auto] gap-2 text-xs font-medium text-muted-foreground">
              <span>SCIM attribute</span>
              <span>User field</span>
              <span className="w-9" />
            </div>
            {rows.map((row, index) => (
              <div
                key={row.key}
                className="grid grid-cols-[1fr_1fr_auto] gap-2"
              >
                <Input
                  aria-label={`SCIM attribute ${index + 1}`}
                  value={row.scim}
                  readOnly={readOnly}
                  placeholder="name.givenName"
                  onChange={(event) =>
                    updateRow(row.key, { scim: event.target.value })
                  }
                  onKeyDown={preventFormSubmit}
                />
                <Input
                  aria-label={`User field ${index + 1}`}
                  value={row.auth0}
                  readOnly={readOnly}
                  placeholder="given_name"
                  onChange={(event) =>
                    updateRow(row.key, { auth0: event.target.value })
                  }
                  onKeyDown={preventFormSubmit}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove mapping ${index + 1}`}
                  disabled={readOnly}
                  onClick={() =>
                    setRows((current) =>
                      current.filter((r) => r.key !== row.key),
                    )
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {rows.length === 0 && (
              <p className="text-sm text-muted-foreground">No mappings.</p>
            )}
            {incompleteRow && (
              <p className="text-sm text-destructive">
                Every mapping needs both a SCIM attribute and a user field.
              </p>
            )}
          </div>
          {!readOnly && (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addRow}
              >
                <Plus className="h-4 w-4" />
                Add mapping
              </Button>
            </div>
          )}
        </div>

        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={save}
              disabled={!dirty || saving || incompleteRow || attributeMissing}
            >
              {saving ? "Saving…" : "Save SCIM settings"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={resetToDefault}
              disabled={!defaults || isDefault}
            >
              <RotateCcw className="h-4 w-4" />
              Reset to default
            </Button>
            {dirty && (
              <span className="self-center text-sm text-muted-foreground">
                Unsaved changes
              </span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
