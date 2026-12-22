import { Create, TextInput, SelectInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { maxLength, required } from "ra-core";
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

const CUSTOM_STRATEGY = "__custom__";
const createStrategyChoices = [
  ...strategyChoices,
  { id: CUSTOM_STRATEGY, name: "Custom" },
];

function validateCustomStrategy(value: string) {
  const strategy = value.trim();
  if (!strategy) return "ra.validation.required";
  if (strategy === CUSTOM_STRATEGY) return "This strategy value is reserved.";
  if (strategy.toLowerCase() === Strategy.EXTERNAL) {
    return '"external" is a legacy strategy. Enter a name of your own, such as crm.';
  }
  if (strategy.includes("|")) {
    return 'A strategy cannot contain "|". It separates the strategy from the id in user IDs.';
  }
  const builtIn = strategyChoices.find(({ id }) => id === strategy);
  if (builtIn) return `Select ${builtIn.name} from the strategy list.`;
}

function StrategyFields() {
  const strategy: unknown = useWatch({ name: "strategy" });
  if (strategy === CUSTOM_STRATEGY) {
    return (
      <TextInput
        source="customStrategy"
        label="Custom strategy"
        validate={[required(), validateCustomStrategy, maxLength(64)]}
        helperText="For users that come from Custom Token Exchange or from actions (api.users.ensure). User IDs become <strategy>|<id>. Actions refer to the connection by its exact name. Interactive login requires a registered connector."
      />
    );
  }
  return strategy === Strategy.GOOGLE_APPS ? (
    <GoogleWorkspaceCreateFields />
  ) : null;
}

export function ConnectionCreate() {
  return (
    <Create
      transform={({ customStrategy, strategy, ...data }) => ({
        ...data,
        strategy:
          strategy === CUSTOM_STRATEGY ? customStrategy.trim() : strategy,
      })}
    >
      <SimpleForm shouldUnregister>
        <FormSections>
          <FormSection title="Connection">
            <FieldPair>
              <TextInput source="name" required />
              <SelectInput
                source="strategy"
                choices={createStrategyChoices}
                validate={required()}
              />
            </FieldPair>
            <StrategyFields />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
