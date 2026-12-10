import { DEFAULT_BRANDING } from "../constants/defaultBranding";
import { Context } from "hono";
import { nanoid } from "nanoid";
import { t } from "i18next";
import { Bindings, RequestContext, Variables } from "../types";
import {
  AuthParams,
  CreateServiceTokenFn,
  CustomEmailProviderMessageType,
  CustomPhoneProviderMessageType,
  EmailProvider,
  EmailServiceAdapter,
  EmailTemplateName,
  LogTypes,
  Strategy,
  User,
} from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";
import { logMessage } from "../helpers/logging";
import { createClientServiceToken } from "../helpers/service-token";
import { getAuthUrl, getIssuer, getUniversalLoginUrl } from "../variables";
import { getConnectionFromIdentifier } from "../utils/username";
import { resolveTenantLanguage } from "../utils/locale";
import { getEnrichedClient } from "../helpers/client";
import { cimdTenantHint } from "../helpers/cimd";
import { getLiquid, renderEmailTemplate } from "./render";
import { resolveFromAddress } from "./from-address";
import { getDefaultTemplate } from "./defaults";
import { MailgunEmailService } from "../email-services/mailgun";
import { ResendEmailService } from "../email-services/resend";
import { PostmarkEmailService } from "../email-services/postmark";
import {
  CUSTOM_EMAIL_PROVIDER_TRIGGER,
  CUSTOM_PHONE_PROVIDER_TRIGGER,
  deliverNotification,
  htmlToText,
} from "../hooks/custom-notification-provider";

/**
 * Email provider name Auth0 tooling sets to hand all email to the action bound
 * to `custom-email-provider` (`{ "name": "custom", "credentials": {} }`).
 */
export const CUSTOM_EMAIL_PROVIDER_NAME = "custom";

function buildCreateServiceToken(
  ctx: RequestContext,
  tenantId: string,
): CreateServiceTokenFn {
  return async (p) => {
    const token = await createClientServiceToken(ctx, tenantId, p, {
      allowControlPlaneFallback: true,
    });
    return token.access_token;
  };
}

/** The explicit tenant id, else the request's; throws when neither is set. */
function resolveTenantId(ctx: RequestContext, tenantId?: string): string {
  const resolved = tenantId ?? ctx.var.tenant_id;
  if (!resolved) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  return resolved;
}

/**
 * The email footer copyright line. Falls back to the tenant id when the
 * tenant has no friendly name, so the line never renders as "© . ...".
 */
function copyrightLine(
  tenant: { id: string; friendly_name?: string },
  options: Record<string, unknown>,
): string {
  return t("copyright", {
    ...options,
    vendorName: tenant.friendly_name || tenant.id,
  });
}

// 5 days, matches the Auth0 default for email-verification tickets and the
// management API's POST /api/v2/tickets/email-verification.
const EMAIL_VERIFICATION_TICKET_TTL_SEC = 432000;

const BUILT_IN_EMAIL_SERVICES: Record<string, () => EmailServiceAdapter> = {
  mailgun: () => new MailgunEmailService(),
  resend: () => new ResendEmailService(),
  postmark: () => new PostmarkEmailService(),
};

export type SendEmailParams = {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  template: string;
  data: Record<string, string>;
  from?: string;
  /**
   * Auth0 `message_type` for the `custom-email-provider` trigger. Without it
   * the message goes straight to the provider (unless the provider is named
   * `custom`, in which case `template` is reported as the type).
   */
  message_type?: CustomEmailProviderMessageType;
  /** Values that must never be logged: the one-time code, tokenized links. */
  secrets?: string[];
  /** The recipient user, or a loader, exposed to the action as `event.user`. */
  user?: User | (() => Promise<User | undefined>);
  /** `event.notification.locale`. */
  locale?: string;
};

/**
 * Send an email. When an action is bound to `custom-email-provider` for this
 * message type the action delivers it; otherwise the tenant's provider does,
 * as before.
 */
export async function sendEmail(
  ctx: RequestContext,
  params: SendEmailParams,
  tenantIdOverride?: string,
) {
  const tenantId = resolveTenantId(ctx, tenantIdOverride);
  const emailProvider = await ctx.env.data.emailProviders.get(tenantId);
  const requireAction = emailProvider?.name === CUSTOM_EMAIL_PROVIDER_NAME;

  if (!params.message_type && !requireAction) {
    return sendWithEmailProvider(ctx, tenantId, emailProvider, params);
  }

  const messageType = params.message_type ?? params.template;
  await deliverNotification(ctx, {
    trigger: CUSTOM_EMAIL_PROVIDER_TRIGGER,
    tenantId,
    messageType,
    recipient: params.to,
    secrets: params.secrets,
    user: params.user,
    requireAction,
    buildNotification: async () => {
      const html = params.html ?? "";
      return {
        message_type: messageType,
        to: params.to,
        from:
          params.from ||
          resolveFromAddress({
            env: ctx.env,
            provider: emailProvider,
            tenant: emailProvider?.default_from_address
              ? null
              : await ctx.env.data.tenants.get(tenantId),
          }),
        subject: params.subject,
        html,
        text: params.text ?? htmlToText(html),
        locale: params.locale ?? "en",
      };
    },
    sendDefault: () =>
      sendWithEmailProvider(ctx, tenantId, emailProvider, params),
  });
}

async function sendWithEmailProvider(
  ctx: RequestContext,
  tenantId: string,
  emailProvider: EmailProvider | null,
  params: SendEmailParams,
) {
  if (!emailProvider) {
    throw new HTTPException(500, { message: "Email provider not found" });
  }

  const builtInFactory = BUILT_IN_EMAIL_SERVICES[emailProvider.name];
  const emailService = builtInFactory
    ? builtInFactory()
    : ctx.env.data.emailService;
  if (!emailService) {
    throw new HTTPException(500, { message: "Email service not configured" });
  }

  // Fields for the custom-email-provider trigger only, not the provider.
  const {
    message_type: _messageType,
    secrets: _secrets,
    user: _user,
    locale: _locale,
    ...providerParams
  } = params;

  try {
    await emailService.send({
      emailProvider,
      ...providerParams,
      from:
        params.from ||
        resolveFromAddress({
          env: ctx.env,
          provider: emailProvider,
          // Only needed when the provider has no default of its own.
          tenant: emailProvider.default_from_address
            ? null
            : await ctx.env.data.tenants.get(tenantId),
        }),
      createServiceToken: buildCreateServiceToken(ctx, tenantId),
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.error(
      `[sendEmail] tenant=${tenantId} provider=${emailProvider.name} template=${params.template} to=${params.to}: ${errorMessage}`,
      err,
    );
    try {
      await logMessage(ctx, tenantId, {
        type: LogTypes.FAILED_SENDING_NOTIFICATION,
        description:
          `email send failed via ${emailProvider.name}: ${errorMessage}`.slice(
            0,
            500,
          ),
        details: {
          provider: emailProvider.name,
          template: params.template,
          to: params.to,
          error: errorMessage,
        },
        waitForCompletion: true,
      });
    } catch (logErr) {
      console.error("[sendEmail] failed to record log entry", logErr);
    }
    throw err;
  }
}

export type SendSmsParams = {
  to: string;
  from?: string;
  text: string;
  code: string;
  /** Auth0 `message_type` for the `custom-phone-provider` trigger. */
  message_type?: CustomPhoneProviderMessageType;
  /** Extra values that must never be logged, e.g. a magic link. */
  secrets?: string[];
  locale?: string;
};

/**
 * Send a text message. When an action is bound to `custom-phone-provider` for
 * this message type the action delivers it; otherwise the SMS connection's
 * provider does, as before.
 */
export async function sendSms(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: SendSmsParams,
) {
  const messageType = params.message_type ?? "otp_verify";
  await deliverNotification(ctx, {
    trigger: CUSTOM_PHONE_PROVIDER_TRIGGER,
    tenantId: resolveTenantId(ctx),
    messageType,
    recipient: params.to,
    secrets: [params.code, ...(params.secrets ?? [])],
    buildNotification: async () => ({
      message_type: messageType,
      recipient: params.to,
      from: params.from ?? "",
      as_text: params.text,
      as_voice: params.text,
      code: params.code,
      delivery_method: "text",
      locale: params.locale ?? "en",
    }),
    sendDefault: () => sendWithSmsConnection(ctx, params),
  });
}

async function sendWithSmsConnection(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: SendSmsParams,
) {
  if (!ctx.var.client_id) {
    throw new HTTPException(500, { message: "Client not found" });
  }

  const client = await getEnrichedClient(
    ctx.env,
    ctx.var.client_id,
    cimdTenantHint(ctx.var.client_id, ctx.var.tenant_id),
  );

  const smsProvider = client.connections.find(
    (c) => c.strategy === Strategy.SMS,
  );
  if (!smsProvider) {
    throw new HTTPException(500, { message: "SMS provider not found" });
  }

  const smsService = ctx.env.data.smsService;
  if (!smsService) {
    throw new HTTPException(500, { message: "SMS service not configured" });
  }

  try {
    await smsService.send({
      options: smsProvider.options,
      to: params.to,
      from: params.from,
      text: params.text,
      template: "auth-code",
      data: {
        code: params.code,
        tenantName: client.tenant.friendly_name,
        tenantId: client.tenant.id,
      },
      createServiceToken: buildCreateServiceToken(ctx, ctx.var.tenant_id),
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.error(
      `[sendSms] tenant=${ctx.var.tenant_id} connection=${smsProvider.name} to=${params.to}: ${errorMessage}`,
      err,
    );
    try {
      await logMessage(ctx, ctx.var.tenant_id, {
        type: LogTypes.FAILED_SENDING_NOTIFICATION,
        description:
          `sms send failed via ${smsProvider.name}: ${errorMessage}`.slice(
            0,
            500,
          ),
        details: {
          connection: smsProvider.name,
          to: params.to,
          error: errorMessage,
        },
        waitForCompletion: true,
      });
    } catch (logErr) {
      console.error("[sendSms] failed to record log entry", logErr);
    }
    throw err;
  }
}

async function buildEmailContext(
  ctx: RequestContext,
  language?: string,
  tenantIdOverride?: string,
) {
  const tenantId = resolveTenantId(ctx, tenantIdOverride);
  const tenant = await ctx.env.data.tenants.get(tenantId);
  if (!tenant) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  // Restrict the requested language to the tenant's enabled_locales; when
  // nothing (matching) was requested, the tenant's first enabled locale is
  // the default instead of English.
  language = resolveTenantLanguage(language, tenant.enabled_locales);

  // Emails use only the logo the tenant (or its control plane) sets: the
  // built-in AuthHero logo is an SVG, which many mail clients don't show, so
  // `withBuiltInBranding` is deliberately not applied here.
  const branding = await ctx.env.data.branding.get(tenantId);
  const logo = emailLogoUrl(branding?.logo_url);
  const buttonColor =
    branding?.colors?.primary || DEFAULT_BRANDING.colors!.primary;

  const options = {
    vendorName: tenant.friendly_name,
    lng: language,
  };

  return { tenant, logo, buttonColor, options, language };
}

/**
 * The logo URL an email may show, or "" for none (the template then shows
 * only the tenant name). A mail client has no base URL to resolve a relative
 * path against, so only absolute http(s) URLs are kept. That also drops the
 * built-in AuthHero logo when a branding read fills it in: it is a relative
 * path on the auth server, and an SVG, which Gmail and Outlook don't render.
 */
export function emailLogoUrl(logoUrl: string | null | undefined): string {
  const url = logoUrl?.trim();
  if (!url || !/^https?:\/\//i.test(url)) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    if (!parsed.hostname) return "";
  } catch {
    return "";
  }
  return url;
}

interface SendTemplatedEmailParams {
  to: string;
  templateName: EmailTemplateName;
  /**
   * Mailgun-side template name preserved for tenants still rendering on the
   * provider. Passed through to `EmailServiceAdapter.send()` regardless of
   * whether we render in-process.
   */
  legacyTemplate: string;
  fallbackSubject: string;
  fallbackHtml: string;
  tenant: { id: string; friendly_name: string; support_url?: string };
  branding: { logo: string; primary_color: string };
  url?: string;
  code?: string;
  language?: string;
  data: Record<string, string>;
  /** Auth0 `message_type` reported to the `custom-email-provider` trigger. */
  messageType: CustomEmailProviderMessageType;
  /** The recipient user, exposed to the action as `event.user`. */
  user?: User;
  /**
   * Extra values that must never be logged, for secrets that aren't passed
   * as `code` / `url` (which would also set template variables).
   */
  secrets?: string[];
}

/**
 * Resolve the tenant's email template (override or bundled default), render
 * with Liquid, and dispatch via `sendEmail`. Falls back to caller-provided
 * inline subject/html when no template resolves. Returns false when the
 * tenant has explicitly disabled the template (caller should treat the send
 * as suppressed).
 */
async function sendTemplatedEmail(
  ctx: RequestContext,
  params: SendTemplatedEmailParams,
  tenantIdOverride?: string,
): Promise<boolean> {
  const tenantId = resolveTenantId(ctx, tenantIdOverride);
  const provider = await ctx.env.data.emailProviders.get(tenantId);
  const fallbackFrom = resolveFromAddress({
    env: ctx.env,
    provider,
    tenant: params.tenant,
  });

  const tOpts = {
    vendorName: params.tenant.friendly_name,
    lng: params.language || "en",
  };

  const vars: Record<string, unknown> = {
    ...params.data,
    tenant: {
      id: params.tenant.id,
      friendly_name: params.tenant.friendly_name,
      // null, not "": an empty string is truthy in Liquid, so
      // `{% if tenant.support_url %}` would render an empty link.
      support_url: params.tenant.support_url || null,
    },
    branding: {
      // null, not "": an empty string is truthy in Liquid, so
      // `{% if branding.logo %}` would render an <img> with no source.
      logo: emailLogoUrl(params.branding.logo) || null,
      primary_color: params.branding.primary_color,
      // Resolve here, not via Liquid `| default:` — React Email escapes
      // single quotes in inline styles to `&#x27;`, which liquidjs then
      // can't parse as a string literal.
      button_text_color: "#ffffff",
      button_border_radius: "4px",
    },
    signature: { enabled: true },
    footer: { address: "" },
    kind_regards: t("kind_regards", tOpts),
    team_signature: t("team_signature", tOpts),
    link_email_fallback_intro: t("link_email_fallback_intro", tOpts),
    url: params.url,
    code: params.code,
  };

  const result = await renderEmailTemplate(
    ctx,
    params.templateName,
    vars,
    fallbackFrom,
    tenantId,
  );

  if (result.kind === "disabled") {
    return false;
  }

  const subject =
    result.kind === "rendered" ? result.email.subject : params.fallbackSubject;
  const html =
    result.kind === "rendered" ? result.email.html : params.fallbackHtml;
  const from = result.kind === "rendered" ? result.email.from : fallbackFrom;

  await sendEmail(
    ctx,
    {
      to: params.to,
      subject,
      html,
      template: params.legacyTemplate,
      data: params.data,
      from,
      message_type: params.messageType,
      // The code and the link carry the secret; keep them out of logs.
      secrets: [params.code, params.url, ...(params.secrets ?? [])].filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      ),
      user: params.user,
      locale: params.language,
    },
    tenantId,
  );
  return true;
}

export async function sendResetPassword(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  to: string,
  // auth0 just has a ticket, but we have a code and a state
  code: string,
  state?: string,
  language?: string,
  routePrefix?: string,
) {
  const emailContext = await buildEmailContext(ctx, language);
  const { tenant, logo, buttonColor, options } = emailContext;
  language = emailContext.language;

  // the auth0 link looks like this:  https://auth.example.com/u/reset-verify?ticket={ticket}#
  const passwordResetUrl = `${getUniversalLoginUrl(ctx.env, undefined, routePrefix)}reset-password?state=${state}&code=${code}`;

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    vendorName: tenant.friendly_name,
    logo,
    passwordResetUrl,
    supportUrl: tenant.support_url || "",
    buttonColor,
    password_reset_title: t("password_reset_title", options),
    passwordResetTitle: t("password_reset_title", options),
    reset_password_email_click_to_reset: t(
      "reset_password_email_click_to_reset",
      options,
    ),
    resetPasswordEmailClickToReset: t(
      "reset_password_email_click_to_reset",
      options,
    ),
    reset_password_email_reset: t("reset_password_email_reset", options),
    resetPasswordEmailReset: t("reset_password_email_reset", options),
    support_info: t("support_info", options),
    supportInfo: t("support_info", options),
    contact_us: t("contact_us", options),
    contactUs: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
    tenantName: tenant.friendly_name,
  };

  try {
    await sendTemplatedEmail(ctx, {
      to,
      templateName: "reset_email",
      legacyTemplate: "auth-password-reset",
      messageType: "reset_email",
      fallbackSubject: t("reset_password_title", options),
      fallbackHtml: `Click here to reset your password: ${passwordResetUrl}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      url: passwordResetUrl,
      language,
      data,
    });
  } catch (err) {
    try {
      await logMessage(ctx, tenant.id, {
        type: LogTypes.FAILED_CHANGE_PASSWORD_REQUEST,
        description: to,
      });
    } catch (logErr) {
      console.error("[sendResetPassword] failed to record log entry", logErr);
    }
    throw err;
  }

  // Log the password reset request
  logMessage(ctx, tenant.id, {
    type: LogTypes.SUCCESS_CHANGE_PASSWORD_REQUEST,
    description: to,
  });
}

export async function sendResetPasswordCode(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  to: string,
  code: string,
  language?: string,
) {
  const emailContext = await buildEmailContext(ctx, language);
  const { tenant, logo, buttonColor, options } = emailContext;
  language = emailContext.language;

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    code,
    vendorName: tenant.friendly_name,
    logo,
    supportUrl: tenant.support_url || "",
    buttonColor,
    welcomeToYourAccount: t("password_reset_title", options),
    password_reset_title: t("password_reset_title", options),
    reset_password_email_enter_code: t(
      "reset_password_email_enter_code",
      options,
    ),
    resetPasswordEmailEnterCode: t("reset_password_email_enter_code", options),
    linkEmailLogin: t("reset_password_email_reset", options),
    reset_password_email_reset: t("reset_password_email_reset", options),
    linkEmailOrEnterCode: t("link_email_or_enter_code", {
      ...options,
      code,
    }),
    codeValid30Mins: t("code_valid_30_minutes", options),
    code_valid_30_minutes: t("code_valid_30_minutes", options),
    support_info: t("support_info", options),
    supportInfo: t("support_info", options),
    contact_us: t("contact_us", options),
    contactUs: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
  };

  try {
    await sendTemplatedEmail(ctx, {
      to,
      templateName: "reset_email_by_code",
      legacyTemplate: "auth-code",
      messageType: "reset_email_by_code",
      fallbackSubject: t("reset_password_title", options),
      fallbackHtml: `Your password reset code is: ${code}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      code,
      language,
      data,
    });
  } catch (err) {
    try {
      await logMessage(ctx, tenant.id, {
        type: LogTypes.FAILED_CHANGE_PASSWORD_REQUEST,
        description: to,
      });
    } catch (logErr) {
      console.error(
        "[sendResetPasswordCode] failed to record log entry",
        logErr,
      );
    }
    throw err;
  }

  logMessage(ctx, tenant.id, {
    type: LogTypes.SUCCESS_CHANGE_PASSWORD_REQUEST,
    description: to,
  });
}

export interface SendCodeParams {
  to: string;
  code: string;
  language?: string;
}

export interface SendLinkParams extends SendCodeParams {
  authParams: AuthParams;
}

export async function sendCode(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  { to, code, language }: SendCodeParams,
) {
  const tenant = await ctx.env.data.tenants.get(ctx.var.tenant_id);
  if (!tenant) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  // Restrict the requested language to the tenant's enabled_locales; when
  // nothing (matching) was requested, the tenant's first enabled locale is
  // the default instead of English.
  language = resolveTenantLanguage(language, tenant.enabled_locales);

  const { connectionType } = getConnectionFromIdentifier(to);

  const branding = await ctx.env.data.branding.get(ctx.var.tenant_id);
  const logo = emailLogoUrl(branding?.logo_url);
  const buttonColor =
    branding?.colors?.primary || DEFAULT_BRANDING.colors!.primary;

  const loginUrl = new URL(getUniversalLoginUrl(ctx.env));

  const options = {
    vendorName: tenant.friendly_name,
    vendorId: tenant.id,
    loginDomain: loginUrl.hostname,
    code,
    lng: language || "en",
  };

  if (connectionType === "email") {
    const data: Record<string, string> = {
      tenantId: tenant.id,
      language: language || "en",
      code,
      vendorName: tenant.friendly_name,
      logo,
      supportUrl: tenant.support_url || "",
      buttonColor,
      welcomeToYourAccount: t("welcome_to_your_account", options),
      welcome_to_your_account: t("welcome_to_your_account", options),
      linkEmailClickToLogin: t("link_email_click_to_login", options),
      link_email_click_to_login: t("link_email_click_to_login", options),
      linkEmailLogin: t("link_email_login", options),
      link_email_login: t("link_email_login", options),
      linkEmailOrEnterCode: t("link_email_or_enter_code", options),
      link_email_or_enter_code: t("link_email_or_enter_code", options),
      codeValid30Mins: t("code_valid_30_minutes", options),
      code_valid_30_minutes: t("code_valid_30_minutes", options),
      code_email_subject: t("code_email_subject", options),
      supportInfo: t("support_info", options),
      support_info: t("support_info", options),
      contactUs: t("contact_us", options),
      contact_us: t("contact_us", options),
      copyright: copyrightLine(tenant, options),
    };

    await sendTemplatedEmail(ctx, {
      to,
      templateName: "verify_email_by_code",
      legacyTemplate: "auth-code",
      messageType: "verification_code",
      fallbackSubject: t("code_email_subject", options),
      fallbackHtml: `Your login code is: ${code}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      code,
      language,
      data,
    });
  } else if (connectionType === "sms") {
    await sendSms(ctx, {
      to,
      text: t("sms_code_text", options),
      code,
      from: tenant.friendly_name,
      message_type: "otp_verify",
      locale: language,
    });
  }

  logMessage(ctx, tenant.id, {
    type: LogTypes.CODE_LINK_SENT,
    description: to,
  });
}

export async function sendLink(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  { to, code, authParams, language }: SendLinkParams,
) {
  const tenant = await ctx.env.data.tenants.get(ctx.var.tenant_id);
  if (!tenant) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  // Restrict the requested language to the tenant's enabled_locales; when
  // nothing (matching) was requested, the tenant's first enabled locale is
  // the default instead of English.
  language = resolveTenantLanguage(language, tenant.enabled_locales);

  if (!authParams.redirect_uri) {
    throw new HTTPException(400, { message: "redirect_uri is required" });
  }

  const { connectionType } = getConnectionFromIdentifier(to);

  const branding = await ctx.env.data.branding.get(ctx.var.tenant_id);
  const logo = emailLogoUrl(branding?.logo_url);
  const buttonColor = branding?.colors?.primary || "";

  const magicLink = new URL(getAuthUrl(ctx.env));
  magicLink.pathname = "passwordless/verify_redirect";
  magicLink.searchParams.set("verification_code", code);
  magicLink.searchParams.set("connection", connectionType);
  magicLink.searchParams.set("client_id", authParams.client_id);
  magicLink.searchParams.set("redirect_uri", authParams.redirect_uri);
  magicLink.searchParams.set("email", to);
  if (authParams.response_type) {
    magicLink.searchParams.set("response_type", authParams.response_type);
  }
  if (authParams.scope) {
    magicLink.searchParams.set("scope", authParams.scope);
  }
  if (authParams.state) {
    magicLink.searchParams.set("state", authParams.state);
  }
  if (authParams.nonce) {
    magicLink.searchParams.set("nonce", authParams.nonce);
  }
  if (authParams.code_challenge) {
    magicLink.searchParams.set("code_challenge", authParams.code_challenge);
  }
  if (authParams.code_challenge_method) {
    magicLink.searchParams.set(
      "code_challenge_method",
      authParams.code_challenge_method,
    );
  }
  if (authParams.audience) {
    magicLink.searchParams.set("audience", authParams.audience);
  }

  const options = {
    vendorName: tenant.friendly_name,
    code,
    lng: language || "en",
  };

  if (connectionType === "email") {
    const data: Record<string, string> = {
      tenantId: tenant.id,
      language: language || "en",
      code,
      vendorName: tenant.friendly_name,
      logo,
      supportUrl: tenant.support_url || "",
      magicLink: magicLink.toString(),
      buttonColor,
      welcomeToYourAccount: t("welcome_to_your_account", options),
      welcome_to_your_account: t("welcome_to_your_account", options),
      linkEmailClickToLogin: t("link_email_click_to_login", options),
      link_email_click_to_login: t("link_email_click_to_login", options),
      linkEmailLogin: t("link_email_login", options),
      link_email_login: t("link_email_login", options),
      linkEmailOrEnterCode: t("link_email_or_enter_code", options),
      link_email_or_enter_code: t("link_email_or_enter_code", options),
      codeValid30Mins: t("code_valid_30_minutes", options),
      code_valid_30_minutes: t("code_valid_30_minutes", options),
      code_email_subject: t("code_email_subject", options),
      supportInfo: t("support_info", options),
      support_info: t("support_info", options),
      contactUs: t("contact_us", options),
      contact_us: t("contact_us", options),
      copyright: copyrightLine(tenant, options),
    };

    await sendTemplatedEmail(ctx, {
      to,
      templateName: "verify_email",
      legacyTemplate: "auth-link",
      messageType: "verification_code",
      fallbackSubject: t("code_email_subject", options),
      fallbackHtml: `Click here to validate your email: ${magicLink.toString()}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      url: magicLink.toString(),
      code,
      language,
      data,
    });
  } else if (connectionType === "sms") {
    // For SMS connection, send the magic link via SMS
    await sendSms(ctx, {
      to,
      text: `${t("link_sms_login", options)}: ${magicLink.toString()}`,
      code,
      from: tenant.friendly_name,
      message_type: "otp_verify",
      secrets: [magicLink.toString()],
      locale: language,
    });
  } else {
    throw new HTTPException(400, {
      message: "Only email and SMS connections are supported for magic links",
    });
  }

  logMessage(ctx, tenant.id, {
    type: LogTypes.CODE_LINK_SENT,
    description: to,
  });
}

/**
 * Where the verification landing page's "Continue" button should lead. Stored
 * on the ticket so the page can send the user back to the app that triggered
 * the email — it never resumes the original login session.
 */
export type EmailVerificationReturnTo = {
  client_id?: string;
  redirect_uri?: string;
};

export interface SendValidateEmailAddressOptions extends EmailVerificationReturnTo {
  /**
   * Where the ticket endpoint redirects after verifying. Set by the login
   * flow so the link lands the user back on the login screen of the session
   * that asked for verification instead of the landing page.
   */
  resultUrl?: string;
}

export async function sendValidateEmailAddress(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  user: User,
  language?: string,
  { resultUrl, client_id, redirect_uri }: SendValidateEmailAddressOptions = {},
) {
  const tenant = await ctx.env.data.tenants.get(ctx.var.tenant_id);
  if (!tenant) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  // Restrict the requested language to the tenant's enabled_locales; when
  // nothing (matching) was requested, the tenant's first enabled locale is
  // the default instead of English.
  language = resolveTenantLanguage(language, tenant.enabled_locales);

  if (!user.email) {
    throw new HTTPException(400, { message: "User has no email" });
  }

  const branding = await ctx.env.data.branding.get(ctx.var.tenant_id);
  const logo = emailLogoUrl(branding?.logo_url);
  const buttonColor =
    branding?.colors?.primary || DEFAULT_BRANDING.colors!.primary;

  const options = {
    vendorName: tenant.friendly_name,
    lng: language || "en",
  };

  // Single-use ticket consumed by GET /u2/tickets/email-verification — the
  // same mechanism as the management API's POST /api/v2/tickets/
  // email-verification. The legacy /u/validate-email page required a live
  // login session (state) plus a code that this flow never minted, so links
  // to it could never work: verification emails are opened later and often
  // on another device.
  const ticketId = nanoid();
  const expiresAt = new Date(
    Date.now() + EMAIL_VERIFICATION_TICKET_TTL_SEC * 1000,
  ).toISOString();
  await ctx.env.data.codes.create(tenant.id, {
    code_id: ticketId,
    code_type: "ticket",
    login_id: ticketId,
    user_id: user.user_id,
    expires_at: expiresAt,
    state: JSON.stringify({
      purpose: "email_verification",
      ...(resultUrl ? { result_url: resultUrl } : {}),
      client_id,
      redirect_uri,
      language,
    }),
  });

  const validationUrl = new URL(
    "u2/tickets/email-verification",
    getIssuer(ctx.env, ctx.var.custom_domain),
  );
  validationUrl.searchParams.set("ticket", ticketId);
  if (!ctx.var.custom_domain) {
    validationUrl.searchParams.set("tenant_id", tenant.id);
  }
  const emailValidationUrl = validationUrl.toString();

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    vendorName: tenant.friendly_name,
    logo,
    emailValidationUrl,
    supportUrl: tenant.support_url || "",
    buttonColor,
    welcomeToYourAccount: t("welcome_to_your_account", options),
    welcome_to_your_account: t("welcome_to_your_account", options),
    verifyEmailVerify: t("verify_email_verify", options),
    verify_email_verify: t("verify_email_verify", options),
    link_email_click_to_login: t("verify_email_verify", options),
    link_email_login: t("verify_email_verify", options),
    supportInfo: t("support_info", options),
    support_info: t("support_info", options),
    contactUs: t("contact_us", options),
    contact_us: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
  };

  try {
    await sendTemplatedEmail(ctx, {
      to: user.email,
      templateName: "verify_email",
      legacyTemplate: "auth-verify-email",
      messageType: "verify_email",
      user,
      fallbackSubject: t("welcome_to_your_account", options),
      fallbackHtml: `Click here to validate your email: ${emailValidationUrl}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      url: emailValidationUrl,
      language,
      data,
    });
  } catch (err) {
    try {
      await logMessage(ctx, tenant.id, {
        type: LogTypes.FAILED_VERIFICATION_EMAIL_REQUEST,
        description: user.email,
        userId: user.user_id,
      });
    } catch (logErr) {
      console.error(
        "[sendValidateEmailAddress] failed to record log entry",
        logErr,
      );
    }
    throw err;
  }

  logMessage(ctx, tenant.id, {
    type: LogTypes.SUCCESS_VERIFICATION_EMAIL_REQUEST,
    description: user.email,
    userId: user.user_id,
  });
}

/**
 * Email a one-time code that verifies the user's email address. Used by the
 * login flow when the database connection's `verification_method` is "code";
 * the code is entered on the u2 email-verification screen.
 */
export async function sendEmailVerificationCode(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  user: User,
  code: string,
  language?: string,
) {
  if (!user.email) {
    throw new HTTPException(400, { message: "User has no email" });
  }

  const emailContext = await buildEmailContext(ctx, language);
  const { tenant, logo, buttonColor, options } = emailContext;
  language = emailContext.language;

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    code,
    vendorName: tenant.friendly_name,
    logo,
    supportUrl: tenant.support_url || "",
    buttonColor,
    welcomeToYourAccount: t("verify_email_title", options),
    welcome_to_your_account: t("verify_email_title", options),
    linkEmailClickToLogin: t("verify_email_enter_code", options),
    link_email_click_to_login: t("verify_email_enter_code", options),
    codeValid30Mins: t("code_valid_30_minutes", options),
    code_valid_30_minutes: t("code_valid_30_minutes", options),
    code_email_subject: t("verify_email_subject", options),
    supportInfo: t("support_info", options),
    support_info: t("support_info", options),
    contactUs: t("contact_us", options),
    contact_us: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
  };

  try {
    await sendTemplatedEmail(ctx, {
      to: user.email,
      templateName: "verify_email_by_code",
      legacyTemplate: "auth-code",
      messageType: "verify_email_by_code",
      user,
      fallbackSubject: t("verify_email_subject", options),
      fallbackHtml: `Your email verification code is: ${code}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      code,
      language,
      data,
    });
  } catch (err) {
    try {
      await logMessage(ctx, tenant.id, {
        type: LogTypes.FAILED_VERIFICATION_EMAIL_REQUEST,
        description: user.email,
        userId: user.user_id,
      });
    } catch (logErr) {
      console.error(
        "[sendEmailVerificationCode] failed to record log entry",
        logErr,
      );
    }
    throw err;
  }

  // sendValidateEmailAddress logs the same type for the link email; say which
  // one this was so the two are distinguishable in the logs.
  logMessage(ctx, tenant.id, {
    type: LogTypes.SUCCESS_VERIFICATION_EMAIL_REQUEST,
    description: `Verification code sent to ${user.email}`,
    userId: user.user_id,
  });
}

export async function sendSignupValidateEmailAddress(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  to: string,
  code: string,
  state: string,
  language?: string,
) {
  const tenant = await ctx.env.data.tenants.get(ctx.var.tenant_id);
  if (!tenant) {
    throw new HTTPException(500, { message: "Tenant not found" });
  }
  // Restrict the requested language to the tenant's enabled_locales; when
  // nothing (matching) was requested, the tenant's first enabled locale is
  // the default instead of English.
  language = resolveTenantLanguage(language, tenant.enabled_locales);

  const branding = await ctx.env.data.branding.get(ctx.var.tenant_id);
  const logo = emailLogoUrl(branding?.logo_url);
  const buttonColor =
    branding?.colors?.primary || DEFAULT_BRANDING.colors!.primary;

  const options = {
    vendorName: tenant.friendly_name,
    lng: language || "en",
  };

  // u2 signup redeems the code; links already sent to /u/signup keep working
  // there while /u exists.
  const signupUrl = `${getUniversalLoginUrl(ctx.env)}signup?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`;

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    vendorName: tenant.friendly_name,
    logo,
    signupUrl,
    setPassword: t("set_password", options),
    registerPasswordAccount: t("register_password_account", options),
    clickToSignUpDescription: t("click_to_sign_up_description", options),
    supportUrl: tenant.support_url || "",
    buttonColor,
    welcomeToYourAccount: t("welcome_to_your_account", options),
    welcome_to_your_account: t("welcome_to_your_account", options),
    verifyEmailVerify: t("verify_email_verify", options),
    verify_email_verify: t("verify_email_verify", options),
    link_email_click_to_login: t("click_to_sign_up_description", options),
    link_email_login: t("set_password", options),
    supportInfo: t("support_info", options),
    support_info: t("support_info", options),
    contactUs: t("contact_us", options),
    contact_us: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
  };

  await sendTemplatedEmail(ctx, {
    to,
    templateName: "verify_email",
    legacyTemplate: "auth-pre-signup-verification",
    messageType: "verify_email",
    // The code is in the link; register it on its own so an action that
    // extracts and logs it is still scrubbed.
    secrets: [code],
    fallbackSubject: t("register_password_account", options),
    fallbackHtml: `Click here to register: ${signupUrl}`,
    tenant,
    branding: { logo, primary_color: buttonColor },
    url: signupUrl,
    language,
    data,
  });
}

export interface SendInvitationParams {
  to: string;
  invitationUrl: string;
  inviterName?: string;
  organizationName: string;
  ttlSec: number;
  language?: string;
  /**
   * Tenant whose email provider, branding, templates and locales are used.
   * Defaults to the request's tenant.
   */
  tenantId?: string;
}

export async function sendInvitation(
  ctx: RequestContext,
  {
    to,
    invitationUrl,
    inviterName,
    organizationName,
    ttlSec,
    language,
    tenantId: tenantIdOverride,
  }: SendInvitationParams,
) {
  const tenantId = resolveTenantId(ctx, tenantIdOverride);
  const emailContext = await buildEmailContext(ctx, language, tenantId);
  const { tenant, logo, buttonColor, options } = emailContext;
  language = emailContext.language;

  const ttlDays = String(Math.max(1, Math.round(ttlSec / 86400)));
  const resolvedInviterName = inviterName || tenant.friendly_name;

  const tOpts = {
    ...options,
    inviterName: resolvedInviterName,
    organizationName,
    ttlDays,
  };

  const data: Record<string, string> = {
    tenantId: tenant.id,
    language: language || "en",
    vendorName: tenant.friendly_name,
    organizationName,
    inviterName: resolvedInviterName,
    logo,
    invitationUrl,
    supportUrl: tenant.support_url || "",
    buttonColor,
    ttlDays,
    invitation_email_subject: t("invitation_email_subject", tOpts),
    invitationEmailSubject: t("invitation_email_subject", tOpts),
    invitation_email_intro: t("invitation_email_intro", tOpts),
    invitationEmailIntro: t("invitation_email_intro", tOpts),
    invitation_email_click_to_accept: t(
      "invitation_email_click_to_accept",
      tOpts,
    ),
    invitationEmailClickToAccept: t("invitation_email_click_to_accept", tOpts),
    invitation_email_accept_button: t("invitation_email_accept_button", tOpts),
    invitationEmailAcceptButton: t("invitation_email_accept_button", tOpts),
    invitation_expires_in: t("invitation_expires_in", tOpts),
    invitationExpiresIn: t("invitation_expires_in", tOpts),
    supportInfo: t("support_info", tOpts),
    support_info: t("support_info", tOpts),
    contactUs: t("contact_us", tOpts),
    contact_us: t("contact_us", tOpts),
    copyright: copyrightLine(tenant, tOpts),
  };

  await sendTemplatedEmail(
    ctx,
    {
      to,
      templateName: "user_invitation",
      legacyTemplate: "auth-invitation",
      messageType: "organization_invitation",
      fallbackSubject: t("invitation_email_subject", tOpts),
      fallbackHtml: `You've been invited to ${organizationName}. Accept your invitation: ${invitationUrl}`,
      tenant,
      branding: { logo, primary_color: buttonColor },
      url: invitationUrl,
      language,
      data,
    },
    tenantId,
  );
}

export interface SendTestEmailParams {
  to: string;
  templateName: EmailTemplateName;
  /** Optional override for the body — defaults to stored override or bundled default. */
  body?: string;
  /** Optional override for the subject — defaults to stored override or bundled default. */
  subject?: string;
  /** Optional override for the from address. */
  from?: string;
  language?: string;
}

/**
 * Send a test email using the provided body/subject (or the stored / bundled
 * default), with realistic-looking sample data. Used by the admin UI's
 * "Send test" button so customizations can be validated before saving.
 */
export async function sendTestEmail(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: SendTestEmailParams,
): Promise<void> {
  const { tenant, logo, buttonColor, options, language } =
    await buildEmailContext(ctx, params.language);

  const provider = await ctx.env.data.emailProviders.get(ctx.var.tenant_id);
  const fallbackFrom = resolveFromAddress({
    env: ctx.env,
    provider,
    tenant,
  });

  let bodySource = params.body;
  let subjectSource = params.subject;
  if (!bodySource || !subjectSource) {
    const stored = await ctx.env.data.emailTemplates.get(
      ctx.var.tenant_id,
      params.templateName,
    );
    const fallback = stored ?? getDefaultTemplate(params.templateName);
    if (!fallback) {
      throw new HTTPException(404, {
        message: `No template body/subject available for ${params.templateName}`,
      });
    }
    if (!bodySource) bodySource = fallback.body;
    if (!subjectSource) subjectSource = fallback.subject;
  }

  const sampleCode = "123456";
  const sampleUrl = `${getAuthUrl(ctx.env)}u/preview?code=${sampleCode}`;

  const vars: Record<string, unknown> = {
    tenant: {
      id: tenant.id,
      friendly_name: tenant.friendly_name,
      support_url: tenant.support_url || null,
    },
    branding: {
      // null, not "": an empty string is truthy in Liquid.
      logo: logo || null,
      primary_color: buttonColor,
      button_text_color: "#ffffff",
      button_border_radius: "4px",
    },
    signature: { enabled: true },
    footer: { address: "" },
    url: sampleUrl,
    code: sampleCode,
    kind_regards: t("kind_regards", options),
    team_signature: t("team_signature", options),
    link_email_fallback_intro: t("link_email_fallback_intro", options),
    password_reset_title: t("password_reset_title", options),
    reset_password_email_click_to_reset: t(
      "reset_password_email_click_to_reset",
      options,
    ),
    reset_password_email_reset: t("reset_password_email_reset", options),
    welcome_to_your_account: t("welcome_to_your_account", options),
    code_email_subject: t("code_email_subject", options),
    code_valid_30_minutes: t("code_valid_30_minutes", options),
    link_email_click_to_login: t("link_email_click_to_login", options),
    link_email_login: t("link_email_login", options),
    link_email_or_enter_code: t("link_email_or_enter_code", {
      ...options,
      code: sampleCode,
    }),
    invitation_email_subject: t("invitation_email_subject", {
      ...options,
      inviterName: "Test User",
      organizationName: "Test Org",
    }),
    invitation_email_intro: t("invitation_email_intro", {
      ...options,
      inviterName: "Test User",
      organizationName: "Test Org",
    }),
    invitation_email_click_to_accept: t(
      "invitation_email_click_to_accept",
      options,
    ),
    invitation_email_accept_button: t(
      "invitation_email_accept_button",
      options,
    ),
    invitation_expires_in: t("invitation_expires_in", {
      ...options,
      ttlDays: 7,
    }),
    support_info: t("support_info", options),
    contact_us: t("contact_us", options),
    copyright: copyrightLine(tenant, options),
  };

  const liquid = getLiquid();
  const [renderedSubject, renderedHtml] = await Promise.all([
    liquid.parseAndRender(subjectSource, vars),
    liquid.parseAndRender(bodySource, vars),
  ]);

  await sendEmail(ctx, {
    to: params.to,
    subject: `[TEST] ${renderedSubject}`,
    html: renderedHtml,
    template: params.templateName,
    data: {},
    from: params.from || fallbackFrom,
    message_type: "try_provider_configuration_email",
    locale: language,
  });
}
