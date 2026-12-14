import { useRecordContext } from "ra-core";
import { TextInput } from "@/components/admin";
import { GroupRecord } from "../types";

export function DetailsTab() {
  const record = useRecordContext<GroupRecord>();
  // The name and external id of a connection group belong to its
  // identity provider; the API refuses to change them.
  const managedByConnection = record?.type === "connection";

  return (
    <div className="flex flex-col gap-4">
      {managedByConnection && (
        <p className="text-sm text-muted-foreground">
          This group is provisioned by its connection, over SCIM or directory
          sync. Its name, external id and members are managed by the identity
          provider; its roles and description are managed here.
        </p>
      )}
      <TextInput source="id" readOnly />
      <TextInput source="name" required readOnly={managedByConnection} />
      <TextInput source="description" multiline />
      <TextInput source="type" readOnly />
      {record?.connection_id && (
        <TextInput source="connection_id" label="Connection" readOnly />
      )}
      {record?.external_id && (
        <TextInput source="external_id" label="External id" readOnly />
      )}
    </div>
  );
}
