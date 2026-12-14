import {
  isDatabaseConnectionStrategy,
  promptSettingSchema,
} from "@authhero/adapter-interfaces";
import type { DataAdapters } from "@authhero/adapter-interfaces";

/**
 * The first login screen for a client: `/u2/login/identifier`, or the
 * combined `/u2/login` screen when the tenant turned `identifier_first` off
 * and the client has a password connection. Falls back to the identifier
 * screen if the prompt settings can't be read.
 */
export async function resolveLoginEntryPath(
  data: Pick<DataAdapters, "promptSettings">,
  client: {
    tenant: { id: string };
    connections: Array<{ strategy: string }>;
  },
): Promise<string> {
  try {
    const settings = promptSettingSchema.parse(
      (await data.promptSettings.get(client.tenant.id)) || {},
    );
    const hasPasswordConnection = client.connections.some((c) =>
      isDatabaseConnectionStrategy(c.strategy),
    );
    if (settings.identifier_first === false && hasPasswordConnection) {
      return "/u2/login";
    }
  } catch {
    // fall back to the identifier screen
  }
  return "/u2/login/identifier";
}
