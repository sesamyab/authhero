import { BooleanInput, NumberInput, SelectInput } from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

// API schema marks refresh_token.* numeric fields as .optional() (accepts
// undefined, not null). NumberInput's default parse returns null for cleared
// fields — override so cleared values become undefined and get omitted from
// the JSON payload.
const parseOptionalNumber = (value: string) => {
  if (value === "" || value == null) return undefined as unknown as number;
  const n = Number(value);
  return Number.isNaN(n) ? (undefined as unknown as number) : n;
};

export function RefreshTokensTab() {
  return (
    <FormSections>
      <FormSection
        title="Rotation"
        description="Whether each exchange returns a new refresh token, and how reuse of an old one is detected."
      >
        <FieldPair>
          <SelectInput
            source="refresh_token.rotation_type"
            emptyText="Non-rotating (default)"
            label="Rotation"
            choices={[
              { id: "non-rotating", name: "Non-rotating (legacy)" },
              { id: "rotating", name: "Rotating (recommended)" },
            ]}
            helperText="Whether refresh tokens are rotated on every exchange."
          />
          <NumberInput
            source="refresh_token.leeway"
            placeholder="30 (default)"
            label="Reuse-detection leeway (seconds)"
            min={0}
            max={600}
            parse={parseOptionalNumber}
            helperText="Seconds after a parent token's first rotation during which presenting it again still mints a sibling child instead of triggering reuse-detection. Only applies when rotation is enabled."
          />
        </FieldPair>
      </FormSection>

      <FormSection
        title="Expiration"
        description="How long refresh tokens last, in seconds. Empty lifetimes fall back to the tenant's session lifetimes."
      >
        <SelectInput
          source="refresh_token.expiration_type"
          label="Expiration type"
          choices={[
            { id: "expiring", name: "Expiring" },
            { id: "non-expiring", name: "Non-expiring" },
          ]}
          emptyText="Expiring (default)"
          helperText="Non-expiring tokens never expire, whatever the lifetimes below say."
        />
        <FieldPair>
          <div className="flex flex-col gap-3">
            <BooleanInput
              source="refresh_token.infinite_token_lifetime"
              label="No absolute expiry"
              helperText="Refresh tokens never reach an absolute expiry."
            />
            <NumberInput
              source="refresh_token.token_lifetime"
              placeholder="Tenant session lifetime (default)"
              label="Absolute lifetime (seconds)"
              min={0}
              max={2592000}
              parse={parseOptionalNumber}
              helperText="Maximum total lifetime of a refresh token chain, in seconds. When empty, the tenant's session lifetime applies."
            />
          </div>
          <div className="flex flex-col gap-3">
            <BooleanInput
              source="refresh_token.infinite_idle_token_lifetime"
              label="No idle expiry"
              helperText="Refresh tokens never expire from not being used."
            />
            <NumberInput
              source="refresh_token.idle_token_lifetime"
              placeholder="Tenant idle session lifetime (default)"
              label="Idle (sliding) lifetime (seconds)"
              min={0}
              max={2592000}
              parse={parseOptionalNumber}
              helperText="How long a refresh token survives without being used, in seconds. When empty, the tenant's idle session lifetime applies."
            />
          </div>
        </FieldPair>
      </FormSection>
    </FormSections>
  );
}
