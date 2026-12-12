import { z } from "@hono/zod-openapi";
import { Connection } from "@authhero/adapter-interfaces";
import {
  OAuth2FetchError,
  OAuth2RequestError,
  OAuth2Tokens,
  UnexpectedResponseError,
  createOAuth2Request,
  sendTokenRequest,
} from "../../oauth2-client";
import {
  googleWorkspaceSubject,
  isGoogleWorkspaceEmail,
} from "../google-workspace";
import {
  DirectoryGroup,
  DirectoryMember,
  DirectoryPage,
  DirectorySource,
  DirectorySourceError,
  DirectoryUser,
} from "./source";

const API_URL = "https://admin.googleapis.com/admin/directory/v1/";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

// Google's maximum page sizes.
const USERS_PER_PAGE = 500;
const GROUPS_PER_PAGE = 200;
const MEMBERS_PER_PAGE = 200;

const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 16_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** A run that is past its deadline still finishes the request it began. */
const MIN_REQUEST_TIMEOUT_MS = 1_000;
/** An access token with less left than this is renewed first. */
const TOKEN_MARGIN_MS = 60_000;

/** 403 reasons that mean "slow down" and not "no access". */
const RATE_LIMIT_REASONS: ReadonlySet<string> = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
]);

const CONSENT_AGAIN =
  "Please complete the Google Workspace connection administrator setup again.";

type ConnectionOptions = Connection["options"];

/** Gives an access token for the Directory API; `renew` after a rejected one. */
export type GoogleAccessTokenProvider = (renew: boolean) => Promise<string>;

/**
 * Access tokens from the administrator's consent. A renewed token is kept for
 * the run only: saving it would rewrite the connection's options, and could
 * undo a change somebody makes at the same moment.
 */
export function adminConsentTokenProvider(
  options: ConnectionOptions,
  /** The renewal is given up on at this time (epoch ms). */
  deadline = Infinity,
): GoogleAccessTokenProvider {
  const expiresAt = Date.parse(options.admin_access_token_expiresin ?? "");
  let token =
    options.admin_access_token && expiresAt - Date.now() > TOKEN_MARGIN_MS
      ? { value: options.admin_access_token, expires_at: expiresAt }
      : undefined;

  return async (renew) => {
    if (!renew && token && token.expires_at - Date.now() > TOKEN_MARGIN_MS) {
      return token.value;
    }
    const { client_id, client_secret, admin_refresh_token } = options;
    if (!client_id || !client_secret || !admin_refresh_token) {
      throw new DirectorySourceError(
        "credentials",
        `The connection has no administrator consent. ${CONSENT_AGAIN}`,
      );
    }
    const tokens = await requestToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id,
        client_secret,
        refresh_token: admin_refresh_token,
      }),
      `Google no longer accepts the administrator's consent. ${CONSENT_AGAIN}`,
      deadline,
    );
    token = {
      value: tokens.accessToken(),
      expires_at: tokens.accessTokenExpiresAt().getTime(),
    };
    return token.value;
  };
}

/** A token request with Google's answers turned into source errors. */
export async function requestToken(
  body: URLSearchParams,
  refusedMessage: string,
  deadline = Infinity,
): Promise<OAuth2Tokens> {
  // The answer is read under the same timeout, so a token request that
  // stalls can't keep the run past its deadline.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeout(deadline));
  try {
    return await sendTokenRequest(
      new Request(createOAuth2Request(TOKEN_URL, body), {
        signal: controller.signal,
      }),
    );
  } catch (err) {
    if (controller.signal.aborted) {
      // The run pauses, and the next one tries again.
      throw new DirectorySourceError(
        "unavailable",
        "Google's token endpoint did not answer in time",
      );
    }
    if (err instanceof OAuth2RequestError) {
      throw new DirectorySourceError(
        "credentials",
        `${refusedMessage} (${err.code})`,
      );
    }
    if (
      err instanceof OAuth2FetchError ||
      (err instanceof UnexpectedResponseError &&
        (err.status === 429 || err.status >= 500))
    ) {
      throw new DirectorySourceError(
        "unavailable",
        "Google's token endpoint could not be reached",
      );
    }
    throw new DirectorySourceError(
      "unexpected",
      "Google's token endpoint gave an unexpected answer",
    );
  } finally {
    clearTimeout(timer);
  }
}

const errorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    errors: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});

const userSchema = z
  .object({
    id: z.string().min(1),
    primaryEmail: z.string().min(1),
    suspended: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .passthrough();

const groupSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  email: z.string().optional(),
  // An int64, which Google sends as a string.
  directMembersCount: z.coerce.number().int().nonnegative().optional(),
});

const memberSchema = z.object({
  // A member of type CUSTOMER has none.
  id: z.string().optional(),
  type: z.string().optional(),
});

const nextPage = { nextPageToken: z.string().optional() };
const usersPageSchema = z.object({
  users: z.array(userSchema).default([]),
  ...nextPage,
});
const groupsPageSchema = z.object({
  groups: z.array(groupSchema).default([]),
  ...nextPage,
});
const membersPageSchema = z.object({
  members: z.array(memberSchema).default([]),
  ...nextPage,
});

export interface GoogleDirectoryParams {
  options: ConnectionOptions;
  getAccessToken: GoogleAccessTokenProvider;
  /** No retry starts after this (epoch ms). */
  deadline?: number;
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** The Google Admin SDK Directory API. */
export function createGoogleDirectory({
  options,
  getAccessToken,
  deadline = Infinity,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: GoogleDirectoryParams): DirectorySource {
  async function get<T extends z.ZodTypeAny>(
    path: string,
    query: Record<string, string | undefined>,
    schema: T,
  ): Promise<z.output<T>> {
    const url = new URL(path, API_URL);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, value);
    }

    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      const token = await getAccessToken(false);
      // The body is read under the same timeout, so a request that stalls
      // can't keep the run past its deadline.
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        requestTimeout(deadline),
      );
      let response: Response | undefined;
      let body: unknown;
      try {
        response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          signal: controller.signal,
        }).catch(() => undefined);
        body = await response?.json().catch(() => undefined);
      } finally {
        clearTimeout(timer);
      }
      if (controller.signal.aborted) {
        // Retried, or the run pauses and the next one goes on from here.
        if (attempt >= MAX_ATTEMPTS || Date.now() >= deadline) {
          throw new DirectorySourceError(
            "unavailable",
            "The Google Directory API did not answer in time",
          );
        }
        continue;
      }

      if (response?.ok) {
        const parsed = schema.safeParse(body);
        if (parsed.success) return parsed.data;
        throw new DirectorySourceError(
          "unexpected",
          "The Google Directory API gave an answer in an unknown format",
        );
      }

      const error = readError(response, body);
      if (response?.status === 401 && !renewed) {
        // No renewal, and no retry, starts after the deadline. The token is
        // likely just expired, so the run pauses and the next one renews it.
        const late = () =>
          new DirectorySourceError(
            "unavailable",
            "The access token expired at the end of the run",
          );
        if (Date.now() >= deadline) throw late();
        renewed = true;
        await getAccessToken(true);
        if (Date.now() >= deadline) throw late();
        continue;
      }
      if (!error.retry) {
        throw new DirectorySourceError(error.code, error.message);
      }
      const wait = retryDelay(response, attempt);
      if (attempt >= MAX_ATTEMPTS || Date.now() + wait > deadline) {
        throw new DirectorySourceError("unavailable", error.message);
      }
      await sleep(wait);
    }
  }

  return {
    async listUsers({ page_token, deleted, limit }) {
      const page = await get(
        "users",
        {
          customer: "my_customer",
          projection: "full",
          maxResults: String(limit ?? USERS_PER_PAGE),
          showDeleted: deleted ? "true" : undefined,
          pageToken: page_token,
        },
        usersPageSchema,
      );
      return toPage(page.nextPageToken, page.users, (user): DirectoryUser => {
        const email = user.primaryEmail.toLowerCase();
        return {
          id: user.id,
          email,
          subject: googleWorkspaceSubject(options, { id: user.id, email }),
          // An archived account can't sign in to Google either.
          suspended: user.suspended === true || user.archived === true,
          in_scope: isGoogleWorkspaceEmail(options, email),
          attributes: user,
        };
      });
    },

    async listGroups({ page_token, limit }) {
      const page = await get(
        "groups",
        {
          customer: "my_customer",
          maxResults: String(limit ?? GROUPS_PER_PAGE),
          pageToken: page_token,
        },
        groupsPageSchema,
      );
      return toPage(
        page.nextPageToken,
        page.groups,
        (group): DirectoryGroup => ({
          id: group.id,
          name: group.name?.trim() ?? "",
          email: group.email?.toLowerCase(),
          direct_members_count: group.directMembersCount,
        }),
      );
    },

    async listMembers({ group_id, transitive, page_token, limit }) {
      const page = await get(
        `groups/${encodeURIComponent(group_id)}/members`,
        {
          includeDerivedMembership: transitive ? "true" : undefined,
          maxResults: String(limit ?? MEMBERS_PER_PAGE),
          pageToken: page_token,
        },
        membersPageSchema,
      );
      // EXTERNAL and OTHER members are not in the directory.
      const members = page.members.flatMap(
        ({ id, type }): DirectoryMember[] => {
          if (type === "CUSTOMER") return [{ type: "everyone" }];
          if (!id) return [];
          if (type === "USER") return [{ type: "user", id }];
          if (type === "GROUP") return [{ type: "group", id }];
          return [];
        },
      );
      return toPage(page.nextPageToken, members, (member) => member);
    },
  };
}

function toPage<T, U>(
  next: string | undefined,
  items: T[],
  convert: (item: T) => U,
): DirectoryPage<U> {
  return { items: items.map(convert), ...(next ? { next } : {}) };
}

/** The time one request may take: 30 seconds, and never past the deadline. */
function requestTimeout(deadline: number): number {
  return Math.max(
    MIN_REQUEST_TIMEOUT_MS,
    Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()),
  );
}

/** Google's own error text is for the administrator of the connection. */
function readError(
  response: Response | undefined,
  body: unknown,
): {
  code: "credentials" | "not_found" | "invalid_page_token" | "unexpected";
  message: string;
  retry: boolean;
} {
  if (!response) {
    return {
      code: "unexpected",
      message: "The Google Directory API could not be reached",
      retry: true,
    };
  }
  const { status } = response;
  const parsed = errorSchema.safeParse(body);
  const details = parsed.success ? parsed.data.error : undefined;
  const reasons = details?.errors?.map((it) => it.reason ?? "") ?? [];
  const message = `The Google Directory API answered ${status}${
    details?.message ? `: ${details.message.slice(0, 300)}` : ""
  }`;

  if (
    status === 429 ||
    status >= 500 ||
    (status === 403 && reasons.some((it) => RATE_LIMIT_REASONS.has(it)))
  ) {
    return { code: "unexpected", message, retry: true };
  }
  if (status === 401 || status === 403) {
    return {
      code: "credentials",
      message: `${message}. The account that is used must be a Google Workspace administrator who may read users and groups.`,
      retry: false,
    };
  }
  if (status === 404) return { code: "not_found", message, retry: false };
  // Google answers 400 "Invalid Input: pageToken" and 410 for old tokens.
  if (
    status === 410 ||
    (status === 400 && /page.?token/i.test(details?.message ?? ""))
  ) {
    return { code: "invalid_page_token", message, retry: false };
  }
  return { code: "unexpected", message, retry: false };
}

/** What Google asks for, else exponential with jitter. */
function retryDelay(response: Response | undefined, attempt: number): number {
  const seconds = Number(response?.headers.get("retry-after") ?? NaN);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const base = Math.min(1000 * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  return base / 2 + Math.random() * (base / 2);
}
