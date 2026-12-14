import { vi } from "vitest";

export interface GoogleUser {
  id: string;
  primaryEmail: string;
  suspended?: boolean;
  [attribute: string]: unknown;
}

export interface GoogleMember {
  type: "USER" | "GROUP" | "CUSTOMER" | "EXTERNAL";
  id?: string;
}

export interface GoogleGroup {
  id: string;
  name?: string;
  email?: string;
  members: GoogleMember[];
}

interface Failure {
  /** Matched against the request's path. */
  path: RegExp;
  status: number;
  reason?: string;
  message?: string;
  headers?: Record<string, string>;
  /** How many requests fail. Default 1. */
  times?: number;
}

export const DIRECTORY_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.member.readonly",
];

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * Google's token endpoint and Directory API, in memory. Replaces the global
 * `fetch`, and refuses everything that is not one of those two.
 */
export class MockGoogle {
  users: GoogleUser[] = [];
  deletedUsers: GoogleUser[] = [];
  groups: GoogleGroup[] = [];
  /** Claims of the next id token, for the account that signs in. */
  claims: Record<string, unknown> = {};
  /** The answer to the next code exchange. */
  tokens: Record<string, unknown> = {};
  /** The next refresh answers `invalid_grant`. */
  consentRevoked = false;
  failures: Failure[] = [];
  /** Smaller than Google's, to force paging. */
  pageSize = 1000;
  requests: URL[] = [];
  tokenRequests: URLSearchParams[] = [];
  validTokens = new Set<string>();
  private issued = 0;

  install() {
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      this.handle(new Request(input, init)),
    );
    return this;
  }

  /** Requests to the Directory API whose path matches. */
  calls(path: RegExp) {
    return this.requests.filter((url) => path.test(url.pathname));
  }

  issueToken() {
    const token = `access-${++this.issued}`;
    this.validTokens.add(token);
    return token;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.href === "https://oauth2.googleapis.com/token") {
      return this.token(new URLSearchParams(await request.text()));
    }
    if (url.origin === "https://admin.googleapis.com") {
      return this.directory(url, request.headers.get("authorization") ?? "");
    }
    throw new Error(`Unexpected request to ${url.origin}${url.pathname}`);
  }

  private token(params: URLSearchParams): Response {
    this.tokenRequests.push(params);
    const grant = params.get("grant_type");
    if (grant === "refresh_token" && this.consentRevoked) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const answer = {
      access_token: this.issueToken(),
      token_type: "Bearer",
      expires_in: 3599,
    };
    if (grant !== "authorization_code") return Response.json(answer);
    return Response.json({
      ...answer,
      id_token: `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
        iss: "https://accounts.google.com",
        aud: "google-client",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        ...this.claims,
      })}.${encode("signature")}`,
      ...this.tokens,
    });
  }

  private directory(url: URL, authorization: string): Response {
    this.requests.push(url);
    const path = url.pathname.replace("/admin/directory/v1/", "");

    const failure = this.failures.find((it) => it.path.test(path));
    if (failure) {
      const left = (failure.times ?? 1) - 1;
      failure.times = left;
      if (left <= 0) this.failures.splice(this.failures.indexOf(failure), 1);
      return this.error(
        failure.status,
        failure.message ?? "Failed",
        failure.reason,
        failure.headers,
      );
    }
    if (!this.validTokens.has(authorization.replace(/^Bearer /, ""))) {
      return this.error(401, "Invalid Credentials", "authError");
    }

    if (path === "users") {
      const deleted = url.searchParams.get("showDeleted") === "true";
      return this.page(url, "users", deleted ? this.deletedUsers : this.users);
    }
    if (path === "groups") {
      return this.page(
        url,
        "groups",
        this.groups.map(({ members, ...group }) => ({
          ...group,
          directMembersCount: String(members.length),
        })),
      );
    }
    const group = /^groups\/([^/]+)\/members$/.exec(path)?.[1];
    const found = this.groups.find((it) => it.id === group);
    if (!found) {
      return this.error(404, `Resource Not Found: groupKey`, "notFound");
    }
    return this.page(
      url,
      "members",
      url.searchParams.get("includeDerivedMembership") === "true"
        ? this.transitiveMembers(found, new Set())
        : found.members,
    );
  }

  private transitiveMembers(
    group: GoogleGroup,
    seen: Set<string>,
  ): GoogleMember[] {
    if (seen.has(group.id)) return [];
    seen.add(group.id);
    const members = new Map<string, GoogleMember>();
    for (const member of group.members) {
      members.set(member.id ?? member.type, member);
      const nested = this.groups.find((it) => it.id === member.id);
      for (const inner of nested ? this.transitiveMembers(nested, seen) : []) {
        members.set(inner.id ?? inner.type, inner);
      }
    }
    return [...members.values()];
  }

  private page(url: URL, name: string, items: unknown[]): Response {
    const offset = Number(url.searchParams.get("pageToken") ?? 0);
    const size = Math.min(
      this.pageSize,
      Number(url.searchParams.get("maxResults") ?? 100),
    );
    const page = items.slice(offset, offset + size);
    return Response.json({
      kind: `admin#directory#${name}`,
      // Google leaves the list out when it is empty.
      ...(page.length > 0 ? { [name]: page } : {}),
      ...(offset + size < items.length
        ? { nextPageToken: String(offset + size) }
        : {}),
    });
  }

  private error(
    status: number,
    message: string,
    reason?: string,
    headers?: Record<string, string>,
  ): Response {
    return Response.json(
      { error: { code: status, message, errors: [{ reason, message }] } },
      { status, headers },
    );
  }
}
