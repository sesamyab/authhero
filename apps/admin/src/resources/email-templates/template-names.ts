import type { EmailTemplateName } from "@authhero/adapter-interfaces";

export const EMAIL_TEMPLATE_DEFINITIONS: ReadonlyArray<{
  name: EmailTemplateName;
  label: string;
  description: string;
}> = [
  {
    name: "verify_email",
    label: "Verification email (link)",
    description: "Sent when a new user signs up. Contains a magic link.",
  },
  {
    name: "verify_email_by_code",
    label: "Verification email (code)",
    description: "Sent when a new user signs up. Contains a one-time code.",
  },
  {
    name: "reset_email",
    label: "Password reset (link)",
    description: "Sent when a user requests a password reset via link.",
  },
  {
    name: "reset_email_by_code",
    label: "Password reset (code)",
    description: "Sent when a user requests a password reset via code.",
  },
  {
    name: "welcome_email",
    label: "Welcome email",
    description: "Sent after a user successfully verifies their account.",
  },
  {
    name: "user_invitation",
    label: "User invitation",
    description: "Sent when a user is invited to an organization.",
  },
  {
    name: "blocked_account",
    label: "Blocked account",
    description: "Sent when an account is blocked due to suspicious activity.",
  },
  {
    name: "stolen_credentials",
    label: "Stolen credentials",
    description:
      "Sent when a user's credentials have been detected in a breach.",
  },
  {
    name: "enrollment_email",
    label: "MFA enrollment",
    description: "Sent when a user is enrolling into multi-factor auth.",
  },
  {
    name: "mfa_oob_code",
    label: "MFA one-time code",
    description: "Sent during multi-factor authentication challenges.",
  },
  {
    name: "change_password",
    label: "Change password (legacy)",
    description: "Legacy template kept for backwards compatibility with Auth0.",
  },
  {
    name: "password_reset",
    label: "Password reset (legacy)",
    description: "Legacy template kept for backwards compatibility with Auth0.",
  },
];

export const EMAIL_TEMPLATE_NAMES: ReadonlyArray<EmailTemplateName> =
  EMAIL_TEMPLATE_DEFINITIONS.map((d) => d.name);

export function getTemplateLabel(name: string): string {
  return EMAIL_TEMPLATE_DEFINITIONS.find((d) => d.name === name)?.label ?? name;
}

export function getTemplateDescription(name: string): string {
  return (
    EMAIL_TEMPLATE_DEFINITIONS.find((d) => d.name === name)?.description ?? ""
  );
}
