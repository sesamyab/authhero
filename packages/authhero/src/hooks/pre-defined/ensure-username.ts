import { OnExecutePostLogin } from "../../types/Hooks";
import { userIdGenerate } from "../../utils/user-id";
import { USERNAME_PASSWORD_PROVIDER } from "../../constants";
import {
  LogTypes,
  Strategy,
  escapeLuceneValue,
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
   * Maximum number of attempts to find a unique username before giving up.
   * @default 10
   */
  maxRetries?: number;
}

/**
 * Slugify a string into a valid username.
 *
 * - Lowercases and normalizes unicode (NFD + strip diacritics)
 * - Replaces non-alphanumeric characters with hyphens
 * - Collapses consecutive hyphens
 * - Trims leading/trailing hyphens
 * - Returns undefined if the result is empty
 */
export function slugify(input: string): string | undefined {
  const slug = input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics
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

/**
 * Find a unique username by appending numeric suffixes if needed.
 *
 * Given candidates `["john", "john-doe"]` it will try:
 * - john → john2 → john3 → ...
 * - john-doe → john-doe2 → john-doe3 → ...
 *
 * If every numbered variant is taken (common for shared mailbox names such
 * as `info`), it falls back to the first candidate with a random suffix
 * (`john-3fa9c1`).
 *
 * Returns the first available username, or undefined if none could be found.
 */
async function findUniqueUsername(
  userAdapter: { list: (tenant_id: string, params?: any) => Promise<any> },
  tenantId: string,
  candidates: string[],
  providers: readonly string[],
  maxRetries: number,
): Promise<string | undefined> {
  for (const base of candidates) {
    // Try the base candidate first
    if (!(await isUsernameTaken(userAdapter, tenantId, base, providers))) {
      return base;
    }

    // Try numbered suffixes
    for (let i = 2; i <= maxRetries + 1; i++) {
      const candidate = `${base}${i}`;
      if (
        !(await isUsernameTaken(userAdapter, tenantId, candidate, providers))
      ) {
        return candidate;
      }
    }
  }

  const fallbackBase = candidates[0];
  if (fallbackBase) {
    for (let i = 0; i < RANDOM_SUFFIX_ATTEMPTS; i++) {
      const candidate = `${fallbackBase}-${userIdGenerate().slice(0, RANDOM_SUFFIX_LENGTH)}`;
      if (
        !(await isUsernameTaken(userAdapter, tenantId, candidate, providers))
      ) {
        return candidate;
      }
    }
  }

  return undefined;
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

    // Retry loop: find a unique username then attempt the write.
    // If a concurrent request claims the same username between our check
    // and write, the unique constraint fires a 409 and we retry.
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      // Find a unique username
      const username = await findUniqueUsername(
        data.users,
        tenantId,
        candidates,
        lookupProviders,
        maxRetries,
      );

      if (!username) {
        await reportFailure(
          event,
          tenantId,
          user.user_id,
          `[ensureUsername] Could not find a unique username for user ${user.user_id} after ${maxRetries} retries`,
        );
        return;
      }

      try {
        if (matchesProvider(user.provider)) {
          // This IS a username-type account — just set the username field
          await data.users.update(tenantId, user.user_id, { username });
        } else {
          // Different provider — create a linked username account
          const usernameUserId = `${writeProvider}|${userIdGenerate()}`;

          await data.users.create(tenantId, {
            user_id: usernameUserId,
            username,
            name: username,
            provider: writeProvider,
            connection,
            email_verified: false,
            is_social: false,
            linked_to: user.user_id,
          });
        }

        // Write succeeded — done
        return;
      } catch (err) {
        if (!isUniqueConstraintError(err)) {
          throw err;
        }
        // Unique constraint conflict — another request claimed this username.
        // Loop back and pick a new candidate.
        console.info(
          `[ensureUsername] Username "${username}" was claimed concurrently, retrying (attempt ${attempt + 1}/${maxRetries})`,
        );
      }
    }

    await reportFailure(
      event,
      tenantId,
      user.user_id,
      `[ensureUsername] Could not allocate a username for user ${user.user_id} after ${maxRetries} conflict retries`,
    );
  };
}
