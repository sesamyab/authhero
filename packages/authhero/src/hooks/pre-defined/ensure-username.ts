import { OnExecutePostLogin } from "../../types/Hooks";
import { toPlainLatin } from "../../utils/plain-latin";
import { userIdGenerate } from "../../utils/user-id";
import { USERNAME_PASSWORD_PROVIDER } from "../../constants";
import {
  LogTypes,
  Strategy,
  type User,
  type UserDataAdapter,
  escapeLuceneValue,
  isUniqueViolation,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";
import { isUniqueConstraintError } from "../../errors/is-unique-constraint-error";
import {
  USERNAME_PASSWORD_PROVIDERS,
  isUsernamePasswordProvider,
} from "../../utils/username-password-provider";

export interface EnsureUsernameOptions {
  /**
   * The connection name used for username accounts.
   * @default Strategy.USERNAME_PASSWORD
   */
  connection?: string;

  /**
   * The provider used for username accounts.
   * @default USERNAME_PASSWORD_PROVIDER
   */
  provider?: string;

  /**
   * How many numbered variants (`john2`, `john3`, ...) are tried for each
   * candidate name.
   * @default 10
   */
  maxRetries?: number;
}

/**
 * Slugify a string into a valid username.
 *
 * - Lowercases and normalizes unicode (NFD + strip diacritics)
 * - Spells out Latin letters without a decomposition (`ø` → `o`, `ß` → `ss`)
 * - Replaces non-alphanumeric characters with hyphens
 * - Collapses consecutive hyphens
 * - Trims leading/trailing hyphens
 * - Returns undefined if the result is empty
 */
export function slugify(input: string): string | undefined {
  const slug = toPlainLatin(input)
    .replace(/[^a-z0-9]+/g, "-") // non-alphanum → hyphen
    .replace(/-+/g, "-") // collapse consecutive hyphens
    .replace(/^-|-$/g, ""); // trim leading/trailing hyphens

  return slug.length > 0 ? slug : undefined;
}

/**
 * Extract candidate usernames from a user's profile fields.
 *
 * Tries the following fields in order:
 * 1. nickname
 * 2. name
 * 3. Local part of email (before @)
 * 4. phone_number
 * 5. Local part of email plus the email domain without its top-level domain
 *    (`info@example-shop.com` → `info-example-shop`). Last, because it is only
 *    needed when shared mailbox names such as `info` or `kontakt` are taken.
 *
 * Each value is slugified. Duplicates are removed while preserving order.
 */
export function extractCandidateUsernames(user: {
  nickname?: string | null;
  name?: string | null;
  email?: string | null;
  phone_number?: string | null;
}): string[] {
  const raw: (string | undefined)[] = [];

  // If nickname/name looks like an email (common when signup defaults
  // them to the email address), drop the @domain part so we don't end
  // up with usernames like "john-doe-hotmail-com".
  const stripEmailDomain = (s: string) =>
    s.includes("@") ? (s.split("@")[0] ?? s) : s;

  if (user.nickname) raw.push(slugify(stripEmailDomain(user.nickname)));
  if (user.name) raw.push(slugify(stripEmailDomain(user.name)));
  if (user.email) {
    const localPart = user.email.split("@")[0];
    if (localPart) raw.push(slugify(localPart));
  }
  if (user.phone_number) raw.push(slugify(user.phone_number));
  if (user.email) {
    const [localPart, domain] = user.email.split("@");
    const domainLabels = domain?.split(".").filter(Boolean) ?? [];
    // Drop the top-level domain: "example-shop.com" → "example-shop".
    const domainName = domainLabels.slice(0, -1).join("-");
    if (localPart && domainName) {
      raw.push(slugify(`${localPart}-${domainName}`));
    }
  }

  // Deduplicate while preserving order
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const c of raw) {
    if (c && !seen.has(c)) {
      seen.add(c);
      candidates.push(c);
    }
  }

  return candidates;
}

/**
 * Check whether a username is already taken for a given tenant and provider.
 */
async function isUsernameTaken(
  userAdapter: { list: (tenant_id: string, params?: any) => Promise<any> },
  tenantId: string,
  username: string,
  providers: readonly string[],
): Promise<boolean> {
  for (const provider of providers) {
    const { users } = await userAdapter.list(tenantId, {
      page: 0,
      per_page: 1,
      include_totals: false,
      q: `username:${escapeLuceneValue(username)} provider:${escapeLuceneValue(provider)}`,
    });
    if (users.length > 0) {
      return true;
    }
  }

  return false;
}

const RANDOM_SUFFIX_ATTEMPTS = 5;
const RANDOM_SUFFIX_LENGTH = 6;
// After this many names based on one candidate were free in the lookup but
// refused at the write, the next candidate is tried. Bounds the writes when
// the lookup doesn't find the accounts that hold the names.
const MAX_REFUSED_PER_CANDIDATE = 3;

/**
 * The usernames to try, grouped by what they are based on.
 *
 * Given candidates `["john", "john-doe"]`:
 * - john → john2 → john3 → ...
 * - john-doe → john-doe2 → john-doe3 → ...
 * - the first candidate with a random suffix (`john-3fa9c1`), for when every
 *   numbered variant is taken (common for shared mailbox names such as `info`).
 */
function getUsernameGroups(
  candidates: string[],
  maxRetries: number,
): string[][] {
  const groups = candidates.map((base) => [
    base,
    ...Array.from({ length: maxRetries }, (_, i) => `${base}${i + 2}`),
  ]);
  groups.push(
    Array.from(
      { length: RANDOM_SUFFIX_ATTEMPTS },
      () =>
        `${candidates[0]}-${userIdGenerate().slice(0, RANDOM_SUFFIX_LENGTH)}`,
    ),
  );
  return groups;
}

/**
 * Check if a user already has a username — either directly on the user
 * or via a linked identity with the username-password provider (username connection).
 */
function userHasUsername(
  user: {
    username?: string | null;
    provider?: string;
    identities?: Array<{
      provider: string;
      profileData?: { username?: string };
    }> | null;
  },
  matchesProvider: (provider?: string) => boolean,
): boolean {
  // If the user itself is a username-type account with a username set
  if (matchesProvider(user.provider) && user.username) {
    return true;
  }

  // Check linked identities for an existing username account
  if (user.identities) {
    return user.identities.some(
      (identity) =>
        matchesProvider(identity.provider) && identity.profileData?.username,
    );
  }

  return false;
}

/**
 * Check whether one of the accounts linked to a user has a username, by
 * reading those accounts.
 */
async function hasLinkedUsername(
  userAdapter: Pick<UserDataAdapter, "get">,
  tenantId: string,
  user: Pick<User, "user_id" | "identities">,
  matchesProvider: (provider?: string) => boolean,
): Promise<boolean> {
  for (const identity of user.identities ?? []) {
    if (!matchesProvider(identity.provider)) continue;
    const linkedUserId = `${identity.provider}|${identity.user_id}`;
    if (linkedUserId === user.user_id) continue;
    const linkedUser = await userAdapter.get(tenantId, linkedUserId);
    if (linkedUser?.username) return true;
  }
  return false;
}

/**
 * Report a username that could not be allocated. A tenant log makes the gap
 * visible in the admin UI; the hook still returns normally so login is never
 * blocked by it.
 */
async function reportFailure(
  event: Parameters<OnExecutePostLogin>[0],
  tenantId: string,
  userId: string,
  description: string,
): Promise<void> {
  console.warn(description);
  try {
    await logMessage(event.ctx, tenantId, {
      type: LogTypes.FAILED_HOOK,
      description,
      userId,
      details: { template_id: "ensure-username" },
    });
  } catch {
    // Logging is best effort; the console warning above is the fallback.
  }
}

/**
 * Creates a post-login hook that ensures every user has a username.
 *
 * **Behavior:**
 * - If the user is a username-type account (username-password provider), it verifies
 *   the `username` field is set. If not, it picks one from the profile fields.
 * - If the user logged in via another provider (email, social, SMS), it checks
 *   whether a linked username account already exists. If not, it creates a new
 *   username account and links it to the current user.
 *
 * **Username candidate extraction (in order):**
 * 1. `nickname`
 * 2. `name`
 * 3. Local part of `email` (before `@`)
 * 4. `phone_number`
 *
 * Each candidate is slugified (lowercased, non-alphanum replaced with hyphens).
 * If the slug is taken, numeric suffixes are tried (e.g. `john`, `john2`, `john3`).
 *
 * @example
 * ```typescript
 * import { init, preDefinedHooks } from "authhero";
 *
 * const { app } = init({
 *   dataAdapter,
 *   hooks: {
 *     onExecutePostLogin: preDefinedHooks.ensureUsername(),
 *   },
 * });
 * ```
 *
 * @example Custom connection name
 * ```typescript
 * preDefinedHooks.ensureUsername({
 *   connection: "my-username-connection",
 *   provider: USERNAME_PASSWORD_PROVIDER,
 *   maxRetries: 20,
 * })
 * ```
 */
export function ensureUsername(
  options?: EnsureUsernameOptions,
): OnExecutePostLogin {
  const connection = options?.connection ?? Strategy.USERNAME_PASSWORD;
  // Value stamped on NEWLY created username accounts. Reads must keep
  // matching legacy "auth2" rows too, so lookups use matchesProvider /
  // lookupProviders rather than this single value.
  const writeProvider = options?.provider ?? USERNAME_PASSWORD_PROVIDER;
  const matchesProvider = options?.provider
    ? (provider?: string) => provider === options.provider
    : isUsernamePasswordProvider;
  const lookupProviders: readonly string[] = options?.provider
    ? [options.provider]
    : USERNAME_PASSWORD_PROVIDERS;
  const maxRetries = Math.max(0, Math.floor(options?.maxRetries ?? 10));

  return async (event, _api) => {
    const { ctx, user } = event;

    if (!user || !ctx) return;

    const tenantId = event.tenant?.id;
    if (!tenantId) return;

    const data = ctx.env.data;

    // Already has a username — nothing to do
    if (userHasUsername(user, matchesProvider)) {
      return;
    }

    // Check if any linked user in the DB already has a username account.
    // The identities array on the primary user may not be populated, so we
    // query the database directly to avoid creating duplicate username accounts.
    if (!matchesProvider(user.provider)) {
      for (const lookupProvider of lookupProviders) {
        const { users: linkedUsernameUsers } = await data.users.list(tenantId, {
          page: 0,
          per_page: 1,
          include_totals: false,
          q: `linked_to:${escapeLuceneValue(user.user_id)} provider:${escapeLuceneValue(lookupProvider)}`,
        });
        if (linkedUsernameUsers.length > 0) {
          return;
        }
      }
    }

    // Some adapters leave linked users out of `list`, and stored identities
    // don't carry the username, so the linked accounts are read by id as well.
    // Without this a user whose name gives another slug than before would get
    // a second username account.
    if (await hasLinkedUsername(data.users, tenantId, user, matchesProvider)) {
      return;
    }

    // Extract candidate usernames from profile
    const candidates = extractCandidateUsernames(user);
    if (candidates.length === 0) {
      await reportFailure(
        event,
        tenantId,
        user.user_id,
        `[ensureUsername] No username candidates found for user ${user.user_id}`,
      );
      return;
    }

    const writeUsername = async (username: string) => {
      if (matchesProvider(user.provider)) {
        // This IS a username-type account — just set the username field
        await data.users.update(tenantId, user.user_id, { username });
        return;
      }
      // Different provider — create a linked username account
      await data.users.create(tenantId, {
        user_id: `${writeProvider}|${userIdGenerate()}`,
        username,
        name: username,
        provider: writeProvider,
        connection,
        email_verified: false,
        is_social: false,
        linked_to: user.user_id,
      });
    };

    // Whether this user has got a username since the login started, from
    // another login at the same time.
    const hasUsernameNow = async () => {
      const current = await data.users.get(tenantId, user.user_id);
      return (
        !!current &&
        (userHasUsername(current, matchesProvider) ||
          (await hasLinkedUsername(
            data.users,
            tenantId,
            current,
            matchesProvider,
          )))
      );
    };

    // Each name is tried once. A name can be refused although the lookup calls
    // it free: another request claimed it in between, or the lookup leaves out
    // the linked account that holds it.
    let recheckUser = false;
    for (const usernames of getUsernameGroups(candidates, maxRetries)) {
      let refused = 0;
      for (const username of usernames) {
        if (
          await isUsernameTaken(data.users, tenantId, username, lookupProviders)
        ) {
          recheckUser = true;
          continue;
        }
        // The names before this one may be taken by this same user.
        if (recheckUser && (await hasUsernameNow())) return;
        recheckUser = false;

        try {
          await writeUsername(username);
          return;
        } catch (err) {
          if (!isUniqueConstraintError(err) && !isUniqueViolation(err)) {
            throw err;
          }
          console.info(
            `[ensureUsername] Username "${username}" is already taken, trying the next one`,
          );
          recheckUser = true;
          refused += 1;
          if (refused >= MAX_REFUSED_PER_CANDIDATE) break;
        }
      }
    }

    await reportFailure(
      event,
      tenantId,
      user.user_id,
      `[ensureUsername] Could not find a unique username for user ${user.user_id}`,
    );
  };
}
