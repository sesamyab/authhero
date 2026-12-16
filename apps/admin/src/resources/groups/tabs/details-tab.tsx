import { useRecordContext } from "ra-core";
import { TextInput } from "@/components/admin";
import { GroupRecord } from "../types";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

export function DetailsTab() {
  const record = useRecordContext<GroupRecord>();
  // The name and external id of a connection group belong to its
  // identity provider; the API refuses to change them.
  const managedByConnection = record?.type === "connection";

  return (
    <FormSections>
      <FormSection
        title="Group"
        description={
          managedByConnection
            ? "This group is provisioned by its connection, over SCIM or directory sync. Its name, external ID and members are managed by the identity provider; its roles and description are managed here."
            : undefined
        }
      >
        <TextInput source="name" required readOnly={managedByConnection} />
        <TextInput source="description" multiline />
        <FieldPair>
          <TextInput source="type" readOnly />
          {record?.connection_id && (
            <TextInput source="connection_id" label="Connection" readOnly />
          )}
        </FieldPair>
        {record?.external_id && (
          <TextInput source="external_id" label="External ID" readOnly />
        )}
      </FormSection>
    </FormSections>
  );
}
