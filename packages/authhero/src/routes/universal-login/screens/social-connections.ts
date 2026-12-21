/**
 * Which of a client's connections the u2 login screens show as social /
 * enterprise buttons. Same rules as the legacy /u identifier page:
 *
 * - Email, SMS and database connections are form inputs, not buttons.
 * - `show_as_button: false` always hides a connection.
 * - Connections with HRD domains are reached by home realm discovery
 *   (email-domain routing) and hidden unless `show_as_button: true`, on
 *   screens that do that routing (the identifier screen) and ask for an
 *   email.
 * - Strategies that refuse embedded browsers (Google) are hidden in in-app
 *   browsers, where the provider would reject the sign-in.
 * - A connection whose strategy has no registered redirect handler — neither a
 *   built-in one nor a custom OAuth2/OIDC handler provided through the
 *   `STRATEGIES` env — can't complete a login (its button throws "Strategy not
 *   found"), so it is hidden unless `show_as_button: true` opts it in. This
 *   leaves ordinary custom-strategy connections (e.g. one created in the admin
 *   UI with empty options) off the login page.
 *
 * Custom OAuth2/OIDC strategies registered through `STRATEGIES` are kept: they
 * have a handler, and fall back to their name and a generic icon.
 */

import type { Connection } from "@authhero/adapter-interfaces";
import {
  Strategy,
  isDatabaseConnectionStrategy,
} from "@authhero/adapter-interfaces";
import { BUILTIN_STRATEGIES, type StrategyHandler } from "../../../strategies";
import { getHrdDomains } from "../../../helpers/hrd";
import { detectEmbeddedBrowser } from "../../../utils/embedded-browser";

/**
 * Whether the connection's strategy has a registered redirect handler: a
 * built-in one, or a custom OAuth2/OIDC handler supplied through the
 * `STRATEGIES` env. Same test {@link findHrdConnection} uses before routing a
 * domain, and what {@link getStrategy} resolves when the button is clicked.
 */
export function hasRegisteredStrategyHandler(
  connection: Connection,
  envStrategies?: Record<string, StrategyHandler>,
): boolean {
  // Own-property checks: a strategy named `constructor` or `toString` is not a
  // registered handler just because it's inherited from `Object.prototype`.
  return (
    Object.hasOwn(BUILTIN_STRATEGIES, connection.strategy) ||
    (envStrategies !== undefined &&
      Object.hasOwn(envStrategies, connection.strategy))
  );
}

export function isFormConnection(connection: Connection): boolean {
  return (
    connection.strategy === Strategy.EMAIL ||
    connection.strategy === Strategy.SMS ||
    isDatabaseConnectionStrategy(connection.strategy)
  );
}

export function isShownAsButton(
  connection: Connection,
  options: {
    embeddedBrowser: boolean;
    hideHrdConnections?: boolean;
    envStrategies?: Record<string, StrategyHandler>;
  },
): boolean {
  if (connection.show_as_button === false) return false;
  // A strategy with no registered handler can't complete a login; hide it
  // unless the operator explicitly opted it in with show_as_button: true.
  if (
    connection.show_as_button !== true &&
    !hasRegisteredStrategyHandler(connection, options.envStrategies)
  ) {
    return false;
  }
  if (
    options.hideHrdConnections !== false &&
    getHrdDomains(connection).length > 0 &&
    connection.show_as_button !== true
  ) {
    return false;
  }
  if (
    options.embeddedBrowser &&
    BUILTIN_STRATEGIES[connection.strategy]?.disableEmbeddedBrowsers
  ) {
    return false;
  }
  return true;
}

/** The connections to render as social / enterprise buttons, in client order. */
export function getButtonConnections(
  connections: Connection[],
  userAgent: string | undefined,
  options: {
    /**
     * Hide HRD connections (default). Only screens whose submit routes the
     * identifier by email domain may hide them; elsewhere the button is the
     * connection's only way in.
     */
    hideHrdConnections?: boolean;
    /**
     * Custom strategy handlers from `ctx.env.STRATEGIES`. Connections whose
     * strategy isn't built-in and isn't registered here are hidden (they can't
     * complete a login) unless they set `show_as_button: true`.
     */
    envStrategies?: Record<string, StrategyHandler>;
  } = {},
): Connection[] {
  const embeddedBrowser = detectEmbeddedBrowser(userAgent) !== undefined;
  // Home realm discovery routes by the email typed on the screen. Without an
  // email or database connection there is no such field, and the button is
  // the connection's only way in.
  const asksForEmail = connections.some(
    (c) =>
      c.strategy === Strategy.EMAIL || isDatabaseConnectionStrategy(c.strategy),
  );
  return connections.filter(
    (c) =>
      !isFormConnection(c) &&
      isShownAsButton(c, {
        embeddedBrowser,
        hideHrdConnections:
          options.hideHrdConnections !== false && asksForEmail,
        envStrategies: options.envStrategies,
      }),
  );
}
