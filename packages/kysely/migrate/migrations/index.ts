import * as baseline from "./2026-07-16T14:00:00_baseline";
import * as codesExpiresAtTs from "./2026-07-16T15:00:00_codes_expires_at_ts";
import * as scimInboundProvisioning from "./2026-08-04T12:00:00_scim_inbound_provisioning";
import * as userBlocked from "./2026-08-05T12:00:00_user_blocked";
import * as promptSettingsLastUsed from "./2026-08-09T12:00:00_prompt_settings_last_used";
import * as actionExecutionsCreatedAtIndex from "./2026-08-10T12:00:00_action_executions_created_at_index";
import * as pageHooks from "./2026-08-11T12:00:00_page_hooks";
import * as refreshTokenSessionId from "./2026-08-20T12:00:00_refresh_token_session_id";
import * as refreshTokenSessionIdBackfill from "./2026-08-21T12:00:00_refresh_token_session_id_backfill";
import * as tenantOperationRows from "./2026-09-01T12:00:00_tenant_operation_rows";
import * as tokenExchangeProfiles from "./2026-09-25T12:00:00_token_exchange_profiles";
import * as promptPartials from "./2026-10-13T12:00:00_prompt_partials";
import * as configInheritance from "./2026-10-21T12:00:00_config_inheritance";
import * as configSyncHash from "./2026-10-26T12:00:00_config_sync_hash";
import * as configSyncMode from "./2026-10-27T12:00:00_config_sync_mode";
import * as rolloutConfig from "./2026-10-28T12:00:00_rollout_config";

/**
 * Kysely runs these in key order and refuses to start if an already-executed
 * migration sorts after a pending one, so the keys must sort in execution
 * order. They are the filenames verbatim (ISO-8601 timestamps), which gives
 * that for free and leaves nothing to hand-maintain: the old scheme keyed
 * these `m1_init` / `n01_` / `o083_`, rolling the letter whenever the digits
 * ran out, and had already drifted — two files sat in this directory unimported
 * and therefore never ran.
 *
 * Upstream reaches the same guarantee with kysely's FileMigrationProvider,
 * which we can't use: this package is bundled by vite and published as `dist`
 * only (see package.json `files`), and it runs on Cloudflare Workers, so there
 * is no migrations directory on disk to read at runtime. Static imports are
 * what survive bundling.
 */
import * as deviceCodes from "./2026-10-29T12:00:00_device_codes";
import * as tenantMemberRequests from "./2026-10-30T12:00:00_tenant_member_requests";
import * as sessionAuthentication from "./2026-11-05T12:00:00_session_authentication";
import * as authenticationMethodsTotpLastStep from "./2026-11-05T13:00:00_authentication_methods_totp_last_step";
import * as sessionTransfer from "./2026-11-12T12:00:00_session_transfer";
import * as connectionSelfService from "./2026-11-18T12:00:00_connection_self_service";
import * as selfServiceSso from "./2026-11-20T12:00:00_self_service_sso";
import * as clientRegistrationTokenInvites from "./2026-11-23T12:00:00_client_registration_token_invites";
import * as themeDark from "./2026-11-24T12:00:00_theme_dark";
import * as brandingLegalLinks from "./2026-11-24T13:00:00_branding_legal_links";
import * as brandingPoweredByLogo from "./2026-12-07T12:00:00_branding_powered_by_logo";
import * as brandingPoweredByLogoDark from "./2026-12-09T12:00:00_branding_powered_by_logo_dark";
import * as brandingPoweredByLogoLink from "./2026-12-10T12:00:00_branding_powered_by_logo_link";
import * as brandingDarkModeToggle from "./2026-12-01T12:00:00_branding_dark_mode_toggle";
import * as themeLogoPlacement from "./2026-12-01T13:00:00_theme_logo_placement";
import * as groups from "./2026-12-11T12:00:00_groups";
import * as groupClosure from "./2026-12-12T12:00:00_group_closure";
import * as scimSamlUserIdAttribute from "./2026-12-13T12:00:00_scim_saml_user_id_attribute";
import * as directoryProvisionings from "./2026-12-14T12:00:00_directory_provisionings";
import * as logsColumnLengths from "./2026-12-23T12:00:00_logs_column_lengths";
import * as tenantManagementApiRateLimit from "./2026-12-28T12:00:00_tenant_management_api_rate_limit";
import * as erasureStorage from "./2026-12-29T12:00:00_erasure_storage";
import * as scimExternalIdsUserIndex from "./2026-12-30T12:00:00_scim_external_ids_user_index";

export default {
  "2026-07-16T14:00:00_baseline": baseline,
  "2026-07-16T15:00:00_codes_expires_at_ts": codesExpiresAtTs,
  "2026-08-04T12:00:00_scim_inbound_provisioning": scimInboundProvisioning,
  "2026-08-05T12:00:00_user_blocked": userBlocked,
  "2026-08-09T12:00:00_prompt_settings_last_used": promptSettingsLastUsed,
  "2026-08-10T12:00:00_action_executions_created_at_index":
    actionExecutionsCreatedAtIndex,
  "2026-08-11T12:00:00_page_hooks": pageHooks,
  "2026-08-20T12:00:00_refresh_token_session_id": refreshTokenSessionId,
  "2026-08-21T12:00:00_refresh_token_session_id_backfill":
    refreshTokenSessionIdBackfill,
  "2026-09-01T12:00:00_tenant_operation_rows": tenantOperationRows,
  "2026-09-25T12:00:00_token_exchange_profiles": tokenExchangeProfiles,
  "2026-10-13T12:00:00_prompt_partials": promptPartials,
  "2026-10-21T12:00:00_config_inheritance": configInheritance,
  "2026-10-26T12:00:00_config_sync_hash": configSyncHash,
  "2026-10-27T12:00:00_config_sync_mode": configSyncMode,
  "2026-10-28T12:00:00_rollout_config": rolloutConfig,
  "2026-10-29T12:00:00_device_codes": deviceCodes,
  "2026-10-30T12:00:00_tenant_member_requests": tenantMemberRequests,
  "2026-11-05T12:00:00_session_authentication": sessionAuthentication,
  "2026-11-05T13:00:00_authentication_methods_totp_last_step":
    authenticationMethodsTotpLastStep,
  "2026-11-12T12:00:00_session_transfer": sessionTransfer,
  "2026-11-18T12:00:00_connection_self_service": connectionSelfService,
  "2026-11-20T12:00:00_self_service_sso": selfServiceSso,
  "2026-11-23T12:00:00_client_registration_token_invites":
    clientRegistrationTokenInvites,
  "2026-11-24T12:00:00_theme_dark": themeDark,
  "2026-11-24T13:00:00_branding_legal_links": brandingLegalLinks,
  "2026-12-01T12:00:00_branding_dark_mode_toggle": brandingDarkModeToggle,
  "2026-12-01T13:00:00_theme_logo_placement": themeLogoPlacement,
  "2026-12-07T12:00:00_branding_powered_by_logo": brandingPoweredByLogo,
  "2026-12-09T12:00:00_branding_powered_by_logo_dark":
    brandingPoweredByLogoDark,
  "2026-12-10T12:00:00_branding_powered_by_logo_link":
    brandingPoweredByLogoLink,
  "2026-12-11T12:00:00_groups": groups,
  "2026-12-12T12:00:00_group_closure": groupClosure,
  "2026-12-13T12:00:00_scim_saml_user_id_attribute": scimSamlUserIdAttribute,
  "2026-12-14T12:00:00_directory_provisionings": directoryProvisionings,
  "2026-12-23T12:00:00_logs_column_lengths": logsColumnLengths,
  "2026-12-28T12:00:00_tenant_management_api_rate_limit":
    tenantManagementApiRateLimit,
  "2026-12-29T12:00:00_erasure_storage": erasureStorage,
  "2026-12-30T12:00:00_scim_external_ids_user_index": scimExternalIdsUserIndex,
};
