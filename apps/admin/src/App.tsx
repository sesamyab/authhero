import { useEffect, useMemo, useState } from "react";
import { CustomRoutes } from "ra-core";
import { AppResource } from "./components/AppResource";
import { userDisplayName } from "./utils/recordDisplayName";
import { getTemplateLabel } from "./resources/email-templates/template-names";
import { Route } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Cloud,
  Code,
  KeyRound,
  Layers,
  Layout,
  Mail,
  Palette,
  PlayCircle,
  Rss,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Type,
  UserCog,
  Users,
  UsersRound,
  Group,
  Webhook,
  Workflow,
  AppWindow,
  ArrowDownUp,
  Send,
} from "lucide-react";
import { Admin } from "@/components/admin";
import { getAuthProvider } from "./authProvider";
import { getDataproviderForTenant } from "./dataProvider";
import { getConfigValue } from "./utils/runtimeConfig";
import { buildUrlWithProtocol } from "./utils/domainUtils";
import { TenantProvider } from "./TenantContext";
import { CertificateErrorDialog } from "./components/CertificateErrorDialog";

import { ClientList, ClientCreate, ClientEdit } from "./resources/clients";
import {
  ConnectionsList,
  ConnectionCreate,
  ConnectionEdit,
} from "./resources/connections";
import {
  TokenExchangeProfileList,
  TokenExchangeProfileCreate,
  TokenExchangeProfileEdit,
} from "./resources/token-exchange-profiles";
import { UsersList, UserCreate, UserEdit } from "./resources/users";
import { GroupList, GroupCreate, GroupEdit } from "./resources/groups";
import {
  DomainList,
  DomainCreate,
  DomainEdit,
} from "./resources/custom-domains";
import { ActionList, ActionCreate, ActionEdit } from "./resources/actions";
import { ActionExecutionShow } from "./resources/action-executions";
import { ActionTriggersList } from "./resources/action-triggers";
import { HookList, HooksCreate, HookEdit } from "./resources/hooks";
import { LogsList, LogShow } from "./resources/logs";
import {
  LogStreamsList,
  LogStreamCreate,
  LogStreamEdit,
} from "./resources/log-streams";
import { SessionShow } from "./resources/sessions";
import { FormsList, FormCreate, FormEdit } from "./resources/forms";
import { FlowsList, FlowCreate, FlowEdit } from "./resources/flows";
import { BrandingList, BrandingEdit } from "./resources/branding";
import { PromptsList, PromptsEdit } from "./resources/prompts";
import {
  ResourceServerList,
  ResourceServerCreate,
  ResourceServerEdit,
} from "./resources/resource-servers";
import { ScopeCreate, ScopeEdit } from "./resources/resource-server-scopes";
import {
  OrganizationList,
  OrganizationCreate,
  OrganizationEdit,
} from "./resources/organizations";
import {
  AttackProtectionList,
  AttackProtectionEdit,
} from "./resources/attack-protection";
import { MfaList, MfaEdit } from "./resources/mfa";
import { SigningKeysList } from "./resources/signing-keys";
import {
  EmailProvidersList,
  EmailProvidersEdit,
} from "./resources/email-providers";
import {
  EmailTemplatesList,
  EmailTemplatesEdit,
} from "./resources/email-templates";
import { SettingsList, SettingsEdit } from "./resources/settings";
import { RoleList, RoleCreate, RoleEdit } from "./resources/roles";
import { Dashboard } from "./resources/dashboard/Dashboard";
import { AnalyticsPage } from "./resources/analytics/AnalyticsPage";
import { TenantDataPage } from "./resources/tenant-data/TenantDataPage";
import { TeamPage } from "./resources/team/TeamPage";
import { Layout as AdminLayout } from "@/components/admin/layout";
import { RouteTitle } from "@/components/DocumentTitle";
import type { CoreLayoutProps } from "ra-core";

/** The vendored layout, plus the browser tab title for every page. */
function AppLayout({ children, ...props }: CoreLayoutProps) {
  return (
    <AdminLayout {...props}>
      <RouteTitle />
      {children}
    </AdminLayout>
  );
}

interface AppProps {
  tenantId: string;
  initialDomain?: string;
  onAuthComplete?: () => void;
}

export function App({ tenantId, initialDomain, onAuthComplete }: AppProps) {
  const [certErrorUrl, setCertErrorUrl] = useState<string | null>(null);
  const selectedDomain = initialDomain || getConfigValue("domain") || "";

  const storedFlag = sessionStorage.getItem("isSingleTenant");
  const sepIdx = storedFlag?.lastIndexOf("|") ?? -1;
  const storedDomain = sepIdx > -1 ? storedFlag!.substring(0, sepIdx) : null;
  const storedValue =
    sepIdx > -1 ? storedFlag!.substring(sepIdx + 1) : storedFlag;
  const [isSingleTenantChecked, setIsSingleTenantChecked] = useState<boolean>(
    storedDomain === selectedDomain && storedValue !== null,
  );

  useEffect(() => {
    if (isSingleTenantChecked || !selectedDomain) return;
    const checkSingleTenant = async () => {
      const apiUrl = buildUrlWithProtocol(selectedDomain);
      try {
        const response = await fetch(`${apiUrl}/api/v2/tenants?per_page=1`, {
          method: "GET",
          headers: { "Content-Type": "application/json" },
        });
        sessionStorage.setItem(
          "isSingleTenant",
          `${selectedDomain}|${response.status === 404}`,
        );
      } catch {
        sessionStorage.setItem("isSingleTenant", `${selectedDomain}|true`);
      }
      setIsSingleTenantChecked(true);
    };
    checkSingleTenant();
  }, [selectedDomain, isSingleTenantChecked]);

  const authProvider = useMemo(() => {
    if (!selectedDomain) return null;
    return getAuthProvider(selectedDomain, onAuthComplete);
  }, [selectedDomain, onAuthComplete]);

  const dataProvider = useMemo(() => {
    const baseProvider = getDataproviderForTenant(tenantId, selectedDomain);
    const wrapped = {} as typeof baseProvider;
    for (const method of Object.keys(baseProvider) as Array<
      keyof typeof baseProvider
    >) {
      const original = baseProvider[method];
      if (typeof original === "function") {
        (wrapped as Record<string, unknown>)[method] = async (
          ...args: unknown[]
        ) => {
          try {
            return await (original as (...a: unknown[]) => unknown).apply(
              baseProvider,
              args,
            );
          } catch (error) {
            const e = error as {
              isCertificateError?: boolean;
              serverUrl?: string;
            };
            if (e?.isCertificateError && e?.serverUrl) {
              setCertErrorUrl(e.serverUrl);
            }
            throw error;
          }
        };
      }
    }
    return wrapped;
  }, [tenantId, selectedDomain, isSingleTenantChecked]);

  if (!isSingleTenantChecked) {
    return <div className="p-4">Checking tenant mode…</div>;
  }
  if (!authProvider || !selectedDomain) {
    return <div className="p-4">Loading…</div>;
  }

  return (
    <TenantProvider tenantId={tenantId}>
      <CertificateErrorDialog
        open={!!certErrorUrl}
        serverUrl={certErrorUrl || ""}
        onClose={() => setCertErrorUrl(null)}
      />
      <Admin
        dataProvider={dataProvider}
        authProvider={authProvider}
        dashboard={Dashboard}
        layout={AppLayout}
        requireAuth={!!selectedDomain}
      >
        <CustomRoutes>
          <Route path="/hooks" element={<HookList />} />
          <Route path="/activity" element={<Dashboard />} />
          <Route
            path="/resource-servers/:id/scopes/create"
            element={<ScopeCreate />}
          />
          <Route
            path="/resource-servers/:id/scopes/:scopeId/edit"
            element={<ScopeEdit />}
          />
        </CustomRoutes>

        <AppResource
          name="analytics"
          icon={BarChart3}
          list={AnalyticsPage}
          options={{ label: "Analytics", menuGroup: "Observability" }}
        />
        <AppResource
          name="clients"
          icon={AppWindow}
          list={ClientList}
          create={ClientCreate}
          edit={ClientEdit}
          options={{ label: "Applications", menuGroup: "Applications" }}
        />
        <AppResource
          name="connections"
          icon={Cloud}
          list={ConnectionsList}
          create={ConnectionCreate}
          edit={ConnectionEdit}
          options={{ menuGroup: "Applications" }}
        />
        <AppResource
          name="token-exchange-profiles"
          icon={ArrowLeftRight}
          list={TokenExchangeProfileList}
          create={TokenExchangeProfileCreate}
          edit={TokenExchangeProfileEdit}
          options={{
            label: "Custom token exchange",
            menuGroup: "Applications",
          }}
        />
        <AppResource
          name="users"
          icon={Users}
          list={UsersList}
          create={UserCreate}
          edit={UserEdit}
          options={{ menuGroup: "Identity" }}
          recordRepresentation={userDisplayName}
        />
        <AppResource
          name="custom-domains"
          icon={Layers}
          list={DomainList}
          create={DomainCreate}
          edit={DomainEdit}
          recordRepresentation={(record) =>
            record?.domain || record?.custom_domain_id || ""
          }
          options={{ menuGroup: "Applications" }}
        />
        <AppResource
          name="actions"
          icon={Code}
          list={ActionList}
          create={ActionCreate}
          edit={ActionEdit}
          options={{ label: "Actions", menuGroup: "Developer" }}
        />
        <AppResource
          name="action-triggers"
          icon={PlayCircle}
          list={ActionTriggersList}
          options={{ label: "Triggers", menuGroup: "Developer" }}
        />
        <AppResource
          name="hooks"
          icon={Webhook}
          create={HooksCreate}
          edit={HookEdit}
          options={{
            label: "Trigger bindings",
            menuGroup: "Developer",
          }}
        />
        <AppResource
          name="logs"
          icon={ScrollText}
          list={LogsList}
          show={LogShow}
          recordRepresentation={(record) =>
            record?.description || record?.type || `Log ${record?.id ?? ""}`
          }
          options={{ menuGroup: "Observability" }}
        />
        <AppResource
          name="log-streams"
          icon={Rss}
          list={LogStreamsList}
          create={LogStreamCreate}
          edit={LogStreamEdit}
          options={{ label: "Log streams", menuGroup: "Observability" }}
        />
        <AppResource name="sessions" show={SessionShow} />
        <AppResource name="refresh-tokens" />
        <AppResource name="action-executions" show={ActionExecutionShow} />
        <AppResource
          name="forms"
          icon={Layout}
          list={FormsList}
          create={FormCreate}
          edit={FormEdit}
          options={{ menuGroup: "Branding" }}
        />
        <AppResource
          name="flows"
          icon={Workflow}
          list={FlowsList}
          create={FlowCreate}
          edit={FlowEdit}
          options={{ label: "Form flows", menuGroup: "Branding" }}
        />
        <AppResource
          name="branding"
          icon={Palette}
          options={{
            label: "Branding",
            hasSingle: true,
            menuGroup: "Branding",
          }}
          list={BrandingList}
          edit={BrandingEdit}
        />
        <AppResource
          name="prompts"
          icon={Type}
          options={{ hasSingle: true, menuGroup: "Branding" }}
          list={PromptsList}
          edit={PromptsEdit}
        />
        <AppResource
          name="resource-servers"
          icon={Activity}
          list={ResourceServerList}
          create={ResourceServerCreate}
          edit={ResourceServerEdit}
          options={{ label: "APIs", menuGroup: "Applications" }}
        />
        <AppResource name="resource-server-scopes" />
        <AppResource name="permissions" />
        <AppResource name="client-grants" />
        <AppResource
          name="groups"
          icon={Group}
          list={GroupList}
          create={GroupCreate}
          edit={GroupEdit}
          options={{ menuGroup: "Identity" }}
        />
        <AppResource
          name="roles"
          icon={Shield}
          list={RoleList}
          create={RoleCreate}
          edit={RoleEdit}
          options={{ menuGroup: "Identity" }}
        />
        <AppResource
          name="organizations"
          icon={UserCog}
          list={OrganizationList}
          create={OrganizationCreate}
          edit={OrganizationEdit}
          options={{ menuGroup: "Identity" }}
        />
        <AppResource
          name="attack-protection"
          icon={AlertTriangle}
          list={AttackProtectionList}
          edit={AttackProtectionEdit}
          options={{
            hasSingle: true,
            label: "Attack protection",
            menuGroup: "Security",
          }}
        />
        <AppResource
          name="mfa"
          icon={ShieldCheck}
          list={MfaList}
          edit={MfaEdit}
          options={{ hasSingle: true, label: "MFA", menuGroup: "Security" }}
        />
        <AppResource
          name="signing-keys"
          icon={KeyRound}
          list={SigningKeysList}
          options={{ label: "Signing keys", menuGroup: "Developer" }}
        />
        <AppResource
          name="email-providers"
          icon={Send}
          list={EmailProvidersList}
          edit={EmailProvidersEdit}
          options={{
            hasSingle: true,
            label: "Email provider",
            menuGroup: "Branding",
          }}
        />
        <AppResource
          name="email-templates"
          icon={Mail}
          list={EmailTemplatesList}
          edit={EmailTemplatesEdit}
          recordRepresentation={(record) => getTemplateLabel(record?.template)}
          options={{
            label: "Email templates",
            menuGroup: "Branding",
          }}
        />
        <AppResource
          name="settings"
          icon={Settings}
          list={SettingsList}
          edit={SettingsEdit}
          options={{ hasSingle: true, menuGroup: "Settings" }}
        />
        <AppResource
          name="tenant-data"
          icon={ArrowDownUp}
          list={TenantDataPage}
          options={{ label: "Import / Export", menuGroup: "Settings" }}
        />
        <AppResource
          name="team"
          icon={UsersRound}
          list={TeamPage}
          options={{ label: "Team", menuGroup: "Settings" }}
        />
      </Admin>
    </TenantProvider>
  );
}
