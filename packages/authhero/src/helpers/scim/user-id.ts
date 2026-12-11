import { Connection, ScimConfiguration } from "@authhero/adapter-interfaces";
import {
  buildFederatedUserId,
  legacyFederatedUserId,
} from "../federated-user-id";
import { scimAttr } from "./group-mapping";
import { parsePath, UnsupportedPatchError } from "./patch";
import { ScimError } from "./responses";

/**
 * Column widths on MySQL, in characters. SQLite and D1 don't enforce them, so
 * they are checked here: every adapter then answers the same 400 instead of a
 * database error on MySQL only.
 */
// `users.user_id` holds 255, but the tables that give a user roles and
// permissions hold 191. A longer id could be provisioned and then never be
// assigned a role.
export const MAX_USER_ID_LENGTH = 191;
const MAX_EMAIL_LENGTH = 255;
const MAX_USERNAME_LENGTH = 128;
const MAX_EXTERNAL_ID_LENGTH = 255;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read a SCIM attribute by path: `userName`, `name.givenName` or
 * `emails[primary eq true].value`. Attribute names match case-insensitively.
 * Undefined when the resource doesn't carry the attribute.
 */
export function readScimAttribute(
  resource: Record<string, unknown>,
  path: string,
): unknown {
  let current: unknown = resource;
  for (const segment of parsePath(path)) {
    if (!isRecord(current)) return undefined;
    const value = scimAttr(current, segment.key);
    if (segment.kind === "plain") {
      current = value;
      continue;
    }
    current = Array.isArray(value)
      ? value.find(
          (item) =>
            isRecord(item) &&
            scimAttr(item, segment.filterAttr) === segment.filterValue,
        )
      : undefined;
  }
  return current;
}

/** Whether `readScimAttribute` can read `path`, so it can be configured. */
export function isSupportedScimAttributePath(path: string): boolean {
  try {
    const segments = parsePath(path);
    return (
      segments.length > 0 && segments.every(({ key }) => key.trim() !== "")
    );
  } catch (err) {
    if (err instanceof UnsupportedPatchError) return false;
    throw err;
  }
}

function isWellFormed(value: string): boolean {
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

function assertMaxLength(
  attribute: string,
  value: string | undefined,
  max: number,
): void {
  // MySQL counts characters, not UTF-16 units. The payload isn't validated, so
  // a value may not be a string at runtime.
  if (typeof value === "string" && [...value].length > max) {
    throw new ScimError(
      400,
      `${attribute} is too long (at most ${max} characters)`,
      "invalidValue",
    );
  }
}

/** Reject identifiers the user tables can't hold. */
export function assertScimIdentifierLengths(fields: {
  email?: string;
  username?: string;
  externalId?: string;
}): void {
  assertMaxLength("email", fields.email, MAX_EMAIL_LENGTH);
  assertMaxLength("userName", fields.username, MAX_USERNAME_LENGTH);
  assertMaxLength("externalId", fields.externalId, MAX_EXTERNAL_ID_LENGTH);
}

/**
 * The `user_id` of a user provisioned with `resource`: the one a login on the
 * connection produces, built from the attribute the configuration names. The
 * raw value is used, since login doesn't normalize it either. Without a usable
 * value this is a 400, never a generated id: that user could not be matched at
 * login.
 *
 * `legacyUserId` is the older `{strategy}|{value}` id a login on the
 * connection also accepts, when the strategy had one.
 */
export function resolveScimUserId(
  connection: Connection,
  configuration: ScimConfiguration,
  resource: Record<string, unknown>,
): { userId: string; legacyUserId?: string } {
  const attribute = configuration.user_id_attribute;
  let value: unknown;
  try {
    value = readScimAttribute(resource, attribute);
  } catch (err) {
    if (!(err instanceof UnsupportedPatchError)) throw err;
    throw new ScimError(
      400,
      `The connection's user_id_attribute "${attribute}" is not a supported attribute path`,
      "invalidValue",
    );
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new ScimError(
      400,
      `${attribute} is required: the user id is built from it`,
      "invalidValue",
    );
  }
  // The id goes into URLs (`meta.location`), which can't carry a lone
  // surrogate. Valid Unicode is kept as sent, so the id still matches login.
  if (!isWellFormed(value)) {
    throw new ScimError(
      400,
      `${attribute} is not valid Unicode`,
      "invalidValue",
    );
  }
  const userId = buildFederatedUserId(connection, value);
  assertMaxLength(
    `The user id built from ${attribute}`,
    userId,
    MAX_USER_ID_LENGTH,
  );
  return { userId, legacyUserId: legacyFederatedUserId(connection, value) };
}
