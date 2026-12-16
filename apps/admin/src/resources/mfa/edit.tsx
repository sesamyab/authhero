import { useWatch } from "react-hook-form";
import {
  TextInput,
  SelectInput,
  BooleanInput,
  NumberInput,
} from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { SecretInput } from "@/common/SecretInput";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { RawJsonTab } from "@/common/RawJsonTab";
import { CustomProviderNotice } from "../hooks/custom-provider-notice";
import { SingletonEdit } from "@/components/ResourcePage";

function FactorRow({ source, label }: { source: string; label: string }) {
  return (
    <div className="flex items-center justify-between rounded-md border bg-card px-3 py-2">
      <span className="text-sm font-medium">{label}</span>
      <BooleanInput source={source} label="" />
    </div>
  );
}

function FactorsTab() {
  return (
    <FormSections>
      <FormSection
        title="MFA policy and factors"
        description="Choose when MFA is required and which factors users may enroll."
      >
        <SelectInput
          source="mfa.policy"
          label="MFA policy"
          choices={[
            { id: "never", name: "Never" },
            { id: "always", name: "Always (required for all logins)" },
            {
              id: "all-applications",
              name: "All applications (Auth0 name for Always)",
            },
            {
              id: "confidence-score",
              name: "Adaptive (not supported: enforced like Always)",
            },
          ]}
          defaultValue="never"
          helperText="Controls when users are prompted for multi-factor authentication. Post-login actions can also require MFA per login with api.multifactor.enable()."
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <FactorRow source="mfa.factors.otp" label="One-time password (OTP)" />
          <FactorRow source="mfa.factors.sms" label="SMS" />
          <FactorRow source="mfa.factors.email" label="Email" />
          <FactorRow
            source="mfa.factors.push_notification"
            label="Push notification"
          />
          <FactorRow
            source="mfa.factors.webauthn_roaming"
            label="WebAuthn (roaming)"
          />
          <FactorRow
            source="mfa.factors.webauthn_platform"
            label="WebAuthn (platform)"
          />
          <FactorRow source="mfa.factors.recovery_code" label="Recovery code" />
          <FactorRow source="mfa.factors.duo" label="Duo" />
        </div>
        <div className="flex flex-col gap-3">
          <BooleanInput
            source="mfa.allow_remember_browser"
            label="Let users remember a device"
            helperText="Show a “Remember this device” option on the MFA challenge when the policy above requires MFA. A remembered browser skips the challenge on later logins (no amr claim is issued for those logins). MFA required by a post-login action follows the action's allowRememberBrowser instead."
          />
          <NumberInput
            source="mfa.remember_browser_lifetime_in_days"
            label="Remember a device for (days)"
            min={1}
            max={365}
            placeholder="30 (default)"
            className="max-w-xs"
            helperText="How long a remembered device skips MFA. Lowering it also shortens devices remembered earlier."
          />
        </div>
      </FormSection>
    </FormSections>
  );
}

function SmsProviderTab() {
  const provider = useWatch({ name: "mfa.sms_provider.provider" }) as
    | string
    | undefined;
  return (
    <FormSections>
      <FormSection
        title="SMS provider"
        description="Configure the provider used to deliver SMS factor codes."
      >
        <CustomProviderNotice triggerId="custom-phone-provider" />
        <SelectInput
          source="mfa.sms_provider.provider"
          label="Provider"
          choices={[
            { id: "twilio", name: "Twilio" },
            { id: "vonage", name: "Vonage" },
            { id: "aws_sns", name: "AWS SNS" },
            { id: "phone_message_hook", name: "Custom hook" },
          ]}
        />
        {provider === "twilio" || !provider ? (
          <div className="flex flex-col gap-4 border-l-2 pl-4">
            <div className="text-sm font-semibold">Twilio</div>
            <FieldPair>
              <TextInput source="mfa.twilio.sid" label="Account SID" />
              <SecretInput source="mfa.twilio.auth_token" label="Auth token" />
            </FieldPair>
            <FieldPair>
              <TextInput
                source="mfa.twilio.from"
                label="From number"
                placeholder="+15551234567"
                helperText="In E.164 format."
              />
              <TextInput
                source="mfa.twilio.messaging_service_sid"
                label="Messaging service SID"
              />
            </FieldPair>
          </div>
        ) : null}
      </FormSection>
    </FormSections>
  );
}

function GuardianPageTab() {
  return (
    <FormSections>
      <FormSection
        title="Guardian MFA page"
        description="Optional custom HTML for the hosted Guardian MFA enrollment screen."
      >
        <BooleanInput
          source="guardian_mfa_page.enabled"
          label="Use custom page"
        />
        <TextInput
          source="guardian_mfa_page.html"
          label="Custom HTML"
          multiline
        />
      </FormSection>
    </FormSections>
  );
}

export function MfaEdit() {
  return (
    <SingletonEdit title="Multi-factor authentication">
      <SimpleForm>
        <UrlTabs defaultValue="factors" className="w-full">
          <TabsList>
            <TabsTrigger value="factors">Factors &amp; policy</TabsTrigger>
            <TabsTrigger value="sms">SMS provider</TabsTrigger>
            <TabsTrigger value="page">Guardian page</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="factors" className="mt-4">
            <FactorsTab />
          </TabsContent>
          <TabsContent value="sms" className="mt-4">
            <SmsProviderTab />
          </TabsContent>
          <TabsContent value="page" className="mt-4">
            <GuardianPageTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </SingletonEdit>
  );
}
