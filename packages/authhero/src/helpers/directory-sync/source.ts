/**
 * What directory sync needs from a directory. The sync, its storage and the
 * Management API only know this interface, so another directory (Microsoft
 * Graph, LDAP, Keycloak) is a new implementation and nothing else.
 */
export interface DirectorySource {
  listUsers(params: ListUsersParams): Promise<DirectoryPage<DirectoryUser>>;
  listGroups(params: ListParams): Promise<DirectoryPage<DirectoryGroup>>;
  listMembers(
    params: ListMembersParams,
  ): Promise<DirectoryPage<DirectoryMember>>;
}

interface ListParams {
  /** `next` of the previous page. */
  page_token?: string;
  /** At most this many items, when fewer than a full page are enough. */
  limit?: number;
}

export interface ListUsersParams extends ListParams {
  /** The users that were deleted from the directory, instead of the others. */
  deleted?: boolean;
}

export interface ListMembersParams extends ListParams {
  group_id: string;
  /** Include the members of groups inside the group. */
  transitive: boolean;
}

export interface DirectoryPage<T> {
  items: T[];
  next?: string;
}

export interface DirectoryUser {
  /** Stable: never changes and is never reused. */
  id: string;
  email: string;
  /** The part of the user id that a sign-in gives the same person. */
  subject: string;
  /** Not allowed to sign in. */
  suspended: boolean;
  /** Whether the user is in one of the connection's domains. */
  in_scope: boolean;
  /** The user as the directory sends it, the source side of the mapping. */
  attributes: Record<string, unknown>;
}

export interface DirectoryGroup {
  id: string;
  name: string;
  email?: string;
  direct_members_count?: number;
}

/** `everyone` is all active users of the directory. */
export type DirectoryMember =
  | { type: "user" | "group"; id: string }
  | { type: "everyone" };

export type DirectorySourceErrorCode =
  /** The credentials are no longer valid, or may not read the directory. */
  | "credentials"
  /** The requested object does not exist. */
  | "not_found"
  /** A page token the directory no longer accepts. */
  | "invalid_page_token"
  /** Rate limits, outages: worth another try later. */
  | "unavailable"
  | "unexpected";

export class DirectorySourceError extends Error {
  readonly code: DirectorySourceErrorCode;

  constructor(code: DirectorySourceErrorCode, message: string) {
    super(message);
    this.name = "DirectorySourceError";
    this.code = code;
  }
}
