import { Create, SimpleForm, TextInput } from "@/components/admin";

/**
 * Creates a tenant group (`POST /api/v2/groups`, an AuthHero extension).
 * Connection groups are created by SCIM or directory sync.
 */
export function GroupCreate() {
  return (
    <Create>
      <SimpleForm>
        <p className="text-sm text-muted-foreground">
          Creates a tenant group whose members you manage here. Groups from an
          identity provider are provisioned on their connection, over SCIM or
          directory sync.
        </p>
        <TextInput
          source="name"
          required
          helperText="1–128 characters, any language or emoji, unique among tenant groups"
        />
        <TextInput source="description" multiline />
      </SimpleForm>
    </Create>
  );
}
