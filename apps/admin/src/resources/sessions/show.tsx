import { useFieldValue } from "ra-core";
import { RecordField, TextField, ReferenceField } from "@/components/admin";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { RawJsonTab } from "@/common/RawJsonTab";
import { Show } from "@/components/ResourcePage";
import { DateTimeField } from "@/components/DateTime";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

/** Text that shows a dash when the value is missing or an empty string. */
function OptionalText({ source }: { source: string }) {
  const value = useFieldValue({ source });
  return <span>{value ? String(value) : "—"}</span>;
}

export function SessionShow() {
  return (
    <Show>
      <UrlTabs defaultValue="details" className="w-full">
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="raw">Raw JSON</TabsTrigger>
        </TabsList>
        <TabsContent value="details" className="mt-4">
          <FormSections>
            <FormSection title="Session">
              <FieldPair>
                <RecordField source="id" label="ID">
                  <TextField source="id" />
                </RecordField>
                <RecordField source="user_id" label="User">
                  <ReferenceField
                    source="user_id"
                    reference="users"
                    link="edit"
                  />
                </RecordField>
              </FieldPair>
              <FieldPair>
                <RecordField source="created_at">
                  <DateTimeField source="created_at" />
                </RecordField>
                <RecordField source="used_at">
                  <DateTimeField source="used_at" />
                </RecordField>
              </FieldPair>
              <FieldPair>
                <RecordField source="expires_at">
                  <DateTimeField source="expires_at" />
                </RecordField>
                <RecordField source="idle_expires_at">
                  <DateTimeField source="idle_expires_at" />
                </RecordField>
              </FieldPair>
            </FormSection>
            <FormSection title="Device">
              <RecordField source="device.last_ip" label="Last IP">
                <OptionalText source="device.last_ip" />
              </RecordField>
              <RecordField
                source="device.last_user_agent"
                label="Last user agent"
              >
                <OptionalText source="device.last_user_agent" />
              </RecordField>
            </FormSection>
          </FormSections>
        </TabsContent>
        <TabsContent value="raw" className="mt-4">
          <RawJsonTab />
        </TabsContent>
      </UrlTabs>
    </Show>
  );
}
