import { useWatch } from "react-hook-form";
import {
  SelectInput,
  BooleanInput,
  NumberInput,
  TextArrayInput,
  AutocompleteArrayInput,
} from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { RawJsonTab } from "@/common/RawJsonTab";
import { SingletonEdit } from "@/components/ResourcePage";

const shieldChoices = [
  { id: "block", name: "Block" },
  { id: "user_notification", name: "User notification" },
  { id: "admin_notification", name: "Admin notification" },
];

function SectionCard({
  title,
  description,
  enabledSource,
  children,
}: {
  title: string;
  description: string;
  enabledSource: string;
  children: React.ReactNode;
}) {
  const enabled = useWatch({ name: enabledSource }) as boolean | undefined;
  return (
    <FormSections>
      <FormSection title={title} description={description}>
        <BooleanInput source={enabledSource} label="Enabled" />
        {enabled ? (
          <div className="flex flex-col gap-4 border-l-2 pl-4">{children}</div>
        ) : null}
      </FormSection>
    </FormSections>
  );
}

function BruteForceTab() {
  return (
    <SectionCard
      title="Brute-force protection"
      description="Throttle repeated failed logins for the same identifier. Locks the account temporarily and (optionally) notifies the user or admins."
      enabledSource="brute_force_protection.enabled"
    >
      <SelectInput
        source="brute_force_protection.mode"
        label="Mode"
        choices={[
          {
            id: "count_per_identifier_and_ip",
            name: "Per identifier and IP",
          },
          { id: "count_per_identifier", name: "Per identifier" },
        ]}
        helperText="Per-identifier counts together with IP triggers earlier on credential-stuffing; per-identifier alone is gentler on shared NAT."
      />
      <NumberInput
        source="brute_force_protection.max_attempts"
        label="Max attempts before block"
      />
      <AutocompleteArrayInput
        source="brute_force_protection.shields"
        label="Shields"
        choices={shieldChoices}
        helperText="Actions to take when the threshold is hit."
      />
      <TextArrayInput
        source="brute_force_protection.allowlist"
        label="Allowlist"
        placeholder="Type an IP or CIDR range and press Enter"
        helperText="IPs (or CIDR ranges) exempt from brute-force throttling — useful for office NAT and test runners."
      />
    </SectionCard>
  );
}

function BreachedPasswordTab() {
  return (
    <SectionCard
      title="Breached password detection"
      description="Block or warn when a user attempts to authenticate with a password known to be exposed in a public breach."
      enabledSource="breached_password_detection.enabled"
    >
      <SelectInput
        source="breached_password_detection.method"
        label="Method"
        choices={[
          { id: "standard", name: "Standard" },
          { id: "enhanced", name: "Enhanced" },
        ]}
        helperText="Enhanced also checks email/IP combinations against breach corpora."
      />
      <AutocompleteArrayInput
        source="breached_password_detection.shields"
        label="Shields"
        choices={shieldChoices}
        helperText="Actions to take on a breached password match."
      />
    </SectionCard>
  );
}

function SuspiciousIpTab() {
  return (
    <SectionCard
      title="Suspicious IP throttling"
      description="Rate-limit logins and signups from individual IPs that look automated. Operates separately from brute-force protection."
      enabledSource="suspicious_ip_throttling.enabled"
    >
      <AutocompleteArrayInput
        source="suspicious_ip_throttling.shields"
        label="Shields"
        choices={shieldChoices}
        helperText="Actions to take when the IP crosses a threshold."
      />
      <TextArrayInput
        source="suspicious_ip_throttling.allowlist"
        label="Allowlist"
        placeholder="Type an IP or CIDR range and press Enter"
        helperText="IPs or CIDR ranges that should never be throttled."
      />

      <FieldPair>
        <div className="flex flex-col gap-3">
          <div className="text-sm font-semibold">Pre-login</div>
          <NumberInput
            source="suspicious_ip_throttling.stage.pre-login.max_attempts"
            label="Max attempts"
          />
          <NumberInput
            source="suspicious_ip_throttling.stage.pre-login.rate"
            label="Rate (ms)"
            helperText="Token refill rate in milliseconds."
          />
        </div>
        <div className="flex flex-col gap-3">
          <div className="text-sm font-semibold">Pre-user-registration</div>
          <NumberInput
            source="suspicious_ip_throttling.stage.pre-user-registration.max_attempts"
            label="Max attempts"
          />
          <NumberInput
            source="suspicious_ip_throttling.stage.pre-user-registration.rate"
            label="Rate (ms)"
            helperText="Token refill rate in milliseconds."
          />
        </div>
      </FieldPair>
    </SectionCard>
  );
}

export function AttackProtectionEdit() {
  return (
    <SingletonEdit title="Attack protection">
      <SimpleForm>
        <UrlTabs defaultValue="brute-force" className="w-full">
          <TabsList>
            <TabsTrigger value="brute-force">Brute force</TabsTrigger>
            <TabsTrigger value="breached-passwords">
              Breached passwords
            </TabsTrigger>
            <TabsTrigger value="suspicious-ip">Suspicious IPs</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="brute-force" className="mt-4">
            <BruteForceTab />
          </TabsContent>
          <TabsContent value="breached-passwords" className="mt-4">
            <BreachedPasswordTab />
          </TabsContent>
          <TabsContent value="suspicious-ip" className="mt-4">
            <SuspiciousIpTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </SingletonEdit>
  );
}
