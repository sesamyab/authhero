import {
  Connection,
  SynchronizeGroups,
  Strategy,
} from "@authhero/adapter-interfaces";
import { hasAdminConsent } from "../google-workspace";
import { supportsDirectoryProvisioning } from "./provisioned-user";

/**
 * Why the connection can't be used for this, in Auth0's words, or undefined.
 * `sync` asks for what a sync needs; a configuration can be prepared before
 * the customer's administrator has completed the setup.
 */
export function directoryRequirementError(
  connection: Connection,
  needs: { synchronize_groups: SynchronizeGroups; sync: boolean },
): string | undefined {
  if (!supportsDirectoryProvisioning(connection)) {
    return "The connection strategy does not support inbound directory provisioning";
  }
  const { options, strategy } = connection;
  if (strategy !== Strategy.GOOGLE_APPS) return undefined;
  if (!options.api_enable_users) {
    return "The Google Workspace Users API is not enabled on the connection. Select the Enable Users API option and go through the setup again.";
  }
  if (needs.synchronize_groups !== "off" && !options.api_enable_groups) {
    return "The Google Workspace Groups API is not enabled on the connection. Select the Enable Groups API option and go through the setup again.";
  }
  if (needs.sync && !hasAdminConsent(options)) {
    return "The connection cannot be synchronized because setup is incomplete. Please complete the Google Workspace connection administrator setup and try again.";
  }
  return undefined;
}
