import { Create } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { fromProfileCreateValues, type ProfileFormValues } from "./formMapping";
import { ProfileFields } from "./profile-fields";

export function TokenExchangeProfileCreate() {
  return (
    <Create
      redirect="edit"
      transform={(data: ProfileFormValues) => fromProfileCreateValues(data)}
    >
      <SimpleForm defaultValues={{ mode: "jwt", keys_source: "jwks_uri" }}>
        <ProfileFields />
      </SimpleForm>
    </Create>
  );
}
