/**
 * The API exposed inside a code Action, rather than the larger server-side
 * Hooks API. Executors record these calls and the host applies them after the
 * handler completes, so every method returns void, including account linking.
 *
 * scripts/generate-code-hook-api-types.mjs turns these types into the runtime
 * declarations supplied to code generators. Keep them aligned with
 * TRIGGER_API_SHAPES and the corresponding host replay implementations.
 */
export type CodeHookApiTrigger = keyof CodeHookApiByTrigger;

export interface ActionClaimAPI {
  /** Values must be JSON serializable. Reserved token claims cannot be set. */
  setCustomClaim(claim: string, value: unknown): void;
}

export interface ActionAccessAPI {
  /** Deny with an error code and an optional human-readable reason. */
  deny(code: string, reason?: string): void;
}

export interface ActionBlockingAccessAPI {
  /** Cancel the login, registration, update, or deletion with an optional reason. */
  deny(reason?: string): void;
}

export interface ActionLinkAPI {
  /** Records a link request; does not return a user or immediately mutate event.user. */
  setLinkedTo(primaryUserId: string): void;
}

export interface ActionRegistrationUserAPI extends ActionLinkAPI {
  /** Metadata values must be JSON serializable. */
  setUserMetadata(key: string, value: unknown): void;
  setAppMetadata(key: string, value: unknown): void;
}

export interface ActionEnsureUserProfile {
  email?: string;
  email_verified?: boolean;
  phone_number?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  nickname?: string;
  picture?: string;
}

export interface ActionEnsureUserParams {
  /** Exact name of a custom connection whose strategy has no login handler. */
  connection: string;
  /**
   * The key in the external system. The user_id becomes `<strategy>|<id>`, or
   * `<connection>|<id>` for a connection with the legacy strategy `external`.
   */
  id: string;
  /** Blank fields are ignored; present fields overwrite on an existing user. */
  profile?: ActionEnsureUserProfile;
  /** Shallow-merged into the user's app_metadata. Must be JSON serializable. */
  app_metadata?: Record<string, unknown>;
}

export interface ActionUsersAPI {
  /**
   * Creates the user `<strategy>|<id>` if missing, otherwise merges the
   * profile and app_metadata into it. Returns nothing: link to it with
   * `api.user.setLinkedTo("<strategy>|<id>")`. A connection with the legacy
   * strategy `external` uses its name instead: `<connection>|<id>`.
   */
  ensure(params: ActionEnsureUserParams): void;
}

export interface ActionRedirectAPI {
  /** Query values are appended to the URL; they must be strings. */
  sendUserTo(url: string, options?: { query?: Record<string, string> }): void;
}

export interface ActionScreenAccessAPI {
  /** Stop the screen (or its submission) and show the reason to the user. */
  deny(reason?: string): void;
}

export interface ActionMultifactorEnableOptions {
  /** Recorded with the request; remembering the browser is not supported yet. */
  allowRememberBrowser?: boolean;
}

export interface ActionMultifactorAPI {
  /**
   * Require MFA for this login with any factor the tenant has enabled.
   * `"none"` never removes MFA required by the tenant policy or another action.
   */
  enable(provider: string, options?: ActionMultifactorEnableOptions): void;
}

export interface ActionExchangeUserAttributes {
  /** The user's id within the named connection, not a full AuthHero user_id. */
  user_id: string;
  email?: string;
  email_verified?: boolean;
  phone_number?: string;
  phone_verified?: boolean;
  username?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  nickname?: string;
  picture?: string;
}

export interface ActionExchangeUserOptions {
  /** Defaults to create_if_not_exists. */
  creationBehavior?: "create_if_not_exists" | "none";
  /** Defaults to none. */
  updateBehavior?: "replace" | "none";
}

export interface ActionNotificationAPI {
  /**
   * The message failed and must not be retried. It is logged and not sent.
   * The reason is truncated to 1024 characters.
   */
  drop(reason?: string): void;
  /**
   * The message failed but can be retried. AuthHero retries it in the
   * background up to 5 times. The reason is truncated to 1024 characters.
   */
  retry(reason?: string): void;
  /**
   * AuthHero extension (not in Auth0): send this message with the tenant's
   * normal email provider or SMS connection instead of this action.
   */
  useDefaultProvider(): void;
}

export interface CodeHookApiByTrigger {
  "validate-registration-username": {
    access: ActionBlockingAccessAPI;
  };
  "post-user-login": {
    accessToken: ActionClaimAPI;
    idToken: ActionClaimAPI;
    access: ActionBlockingAccessAPI;
    /**
     * Not supported in AuthHero yet: the call is reported as an
     * `unsupported_api` error on the execution and ignored.
     */
    prompt: {
      render(formId: string): void;
    };
    /**
     * Not supported in AuthHero yet: the call is reported as an
     * `unsupported_api` error on the execution and ignored.
     */
    redirect: ActionRedirectAPI;
    user: ActionLinkAPI;
    users: ActionUsersAPI;
    multifactor: ActionMultifactorAPI;
  };
  "credentials-exchange": {
    accessToken: ActionClaimAPI;
    idToken: ActionClaimAPI;
    access: ActionAccessAPI;
  };
  "pre-user-registration": {
    user: ActionRegistrationUserAPI;
    users: ActionUsersAPI;
    access: ActionAccessAPI;
    validation: {
      error(code: string, message: string): void;
    };
  };
  "post-user-registration": {};
  "pre-user-update": {
    access: ActionBlockingAccessAPI;
  };
  "post-user-update": {};
  "pre-user-deletion": {
    access: ActionBlockingAccessAPI;
  };
  "post-user-deletion": {};
  "pre-screen": {
    /** Send the user somewhere else instead of showing or submitting the screen. */
    redirect: ActionRedirectAPI;
    access: ActionScreenAccessAPI;
  };
  "custom-email-provider": {
    /** If several of these are called, only the last call counts. */
    notification: ActionNotificationAPI;
  };
  "custom-phone-provider": {
    /** If several of these are called, only the last call counts. */
    notification: ActionNotificationAPI;
  };
  "custom-token-exchange": {
    /** Validate the subject token, then call exactly one user selector or reject it. */
    authentication: {
      /** Select an existing full AuthHero user_id. */
      setUserById(userId: string): void;
      /** Select a user by connection name and validated user attributes. */
      setUserByConnection(
        connection: string,
        attributes: ActionExchangeUserAttributes,
        options?: ActionExchangeUserOptions,
      ): void;
    };
    access: {
      deny(code: string, reason?: string): void;
      rejectInvalidSubjectToken(reason?: string): void;
    };
  };
}
