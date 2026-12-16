import { Create, TextInput, SelectInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { useWatch } from "react-hook-form";
import { Strategy, DATABASE_CONNECTION_STRATEGY } from "@/utils/Strategy";
import { GoogleWorkspaceCreateFields } from "./google-workspace";

export const strategyChoices = [
  { id: Strategy.EMAIL, name: "Email" },
  { id: Strategy.GOOGLE_OAUTH2, name: "Google" },
  { id: Strategy.GOOGLE_APPS, name: "Google Workspace" },
  { id: Strategy.FACEBOOK, name: "Facebook" },
  { id: Strategy.APPLE, name: "Apple" },
  { id: Strategy.GITHUB, name: "GitHub" },
  { id: Strategy.WINDOWSLIVE, name: "Microsoft Account" },
  { id: Strategy.WAAD, name: "Microsoft Azure AD" },
  { id: Strategy.VIPPS, name: "Vipps" },
  { id: Strategy.OAUTH2, name: "OAuth2" },
  { id: Strategy.OIDC, name: "OpenID Connect" },
  { id: Strategy.OKTA, name: "Okta" },
  { id: DATABASE_CONNECTION_STRATEGY, name: "Database" },
  { id: Strategy.SMS, name: "SMS" },
  { id: Strategy.SAMLP, name: "SAML" },
];

function StrategyFields() {
  const strategy: unknown = useWatch({ name: "strategy" });
  return strategy === Strategy.GOOGLE_APPS ? (
    <GoogleWorkspaceCreateFields />
  ) : null;
}

export function ConnectionCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="Connection">
            <FieldPair>
              <TextInput source="name" required />
              <SelectInput source="strategy" choices={strategyChoices} />
            </FieldPair>
            <StrategyFields />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
