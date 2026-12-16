import { NumberInput, SelectInput } from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { validateIdleWithin, validatePositiveHours } from "../validators";

export function SessionTab() {
  return (
    <FormSections>
      <FormSection
        title="Session lifetime"
        description="How long users stay signed in, in hours. For example 72 for 3 days or 168 for 7 days."
      >
        <FieldPair>
          <NumberInput
            source="idle_session_lifetime"
            placeholder="No limit (default)"
            label="Idle session lifetime (hours)"
            min={0}
            validate={validateIdleWithin("session_lifetime")}
            helperText="Ends a session that has not been used for this long."
          />
          <NumberInput
            source="session_lifetime"
            placeholder="No limit (default)"
            label="Session lifetime (hours)"
            min={0}
            validate={validatePositiveHours}
            helperText="Ends every session after this long, however active."
          />
        </FieldPair>
      </FormSection>

      <FormSection title="Session cookie">
        <SelectInput
          source="session_cookie.mode"
          label="Session cookie mode"
          emptyText="Persistent (default)"
          choices={[
            { id: "persistent", name: "Persistent" },
            { id: "non-persistent", name: "Non-persistent" },
          ]}
          helperText="Persistent keeps users signed in after the browser closes. Non-persistent ends the session when the browser closes."
        />
      </FormSection>

      <FormSection
        title="Non-persistent sessions"
        description="As the lifetimes above, for sessions with a non-persistent cookie. Stored for Auth0 compatibility; AuthHero does not apply them yet."
      >
        <FieldPair>
          <NumberInput
            source="idle_ephemeral_session_lifetime"
            label="Idle lifetime (hours)"
            min={0}
            validate={validateIdleWithin("ephemeral_session_lifetime")}
          />
          <NumberInput
            source="ephemeral_session_lifetime"
            label="Lifetime (hours)"
            min={0}
            validate={validatePositiveHours}
          />
        </FieldPair>
      </FormSection>
    </FormSections>
  );
}
