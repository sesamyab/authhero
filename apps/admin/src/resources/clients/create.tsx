import { useState } from "react";
import { Globe, Monitor, Server, Smartphone } from "lucide-react";
import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

type AppType = "spa" | "native" | "regular_web" | "non_interactive";

const APP_TYPES: Array<{
  id: AppType;
  label: string;
  description: string;
  icon: typeof Globe;
}> = [
  {
    id: "regular_web",
    label: "Regular web app",
    description: "Server-rendered app with a backend that can hold a secret.",
    icon: Globe,
  },
  {
    id: "spa",
    label: "Single page app",
    description: "Browser-only app (React, Vue, etc.). PKCE, no client secret.",
    icon: Monitor,
  },
  {
    id: "native",
    label: "Native app",
    description: "Mobile or desktop app. PKCE, no client secret.",
    icon: Smartphone,
  },
  {
    id: "non_interactive",
    label: "Machine to machine",
    description:
      "Backend service or CLI. Client credentials grant — no user redirects.",
    icon: Server,
  },
];

// Trim once on submit; trimming in the input's parse would eat spaces mid-typing.
function trimClientId(data: Record<string, unknown>) {
  const { client_id, ...rest } = data;
  const trimmed = typeof client_id === "string" ? client_id.trim() : "";
  return trimmed ? { ...rest, client_id: trimmed } : rest;
}

export function ClientCreate() {
  const [appType, setAppType] = useState<AppType | null>(null);

  if (!appType) {
    return (
      <Create>
        <FormSections>
          <FormSection
            title="Choose application type"
            description="Picks sensible defaults for grant types and auth method. You can change individual fields later."
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {APP_TYPES.map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setAppType(t.id)}
                    className={cn(
                      "text-left rounded-lg border p-4 hover:border-primary hover:bg-accent transition-colors",
                      "flex flex-col gap-2",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Icon className="h-5 w-5" />
                      <span className="font-medium">{t.label}</span>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {t.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </FormSection>
        </FormSections>
      </Create>
    );
  }

  const isM2M = appType === "non_interactive";

  return (
    <Create transform={trimClientId}>
      <SimpleForm defaultValues={{ app_type: appType }}>
        <FormSections>
          <FormSection title="Application">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label className="text-xs text-muted-foreground">
                  Application type
                </Label>
                <div className="text-sm font-medium">
                  {APP_TYPES.find((t) => t.id === appType)?.label}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAppType(null)}
              >
                Change
              </Button>
            </div>
            <FieldPair>
              <TextInput source="name" required />
              <TextInput
                source="client_id"
                label="Client ID (optional)"
                placeholder="Generated (default)"
                helperText="Cannot be changed after creation."
              />
            </FieldPair>
            {!isM2M && (
              <TextInput
                source="callbacks"
                label="Callback URL (optional)"
                helperText="Where the auth server redirects after login. You can add more later."
                parse={(v: string) => (v ? [v] : [])}
                format={(v: string[] | undefined) => (v && v[0]) || ""}
              />
            )}
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
