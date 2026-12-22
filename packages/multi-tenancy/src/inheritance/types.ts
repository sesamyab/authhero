import type {
  Action,
  Branding,
  Connection,
  EmailProvider,
  Hook,
  HookCode,
  PromptSetting,
  ResourceServer,
  Theme,
} from "authhero";

/** Plain config rows for one tenant. Singletons are `null` when unset. */
export interface ConfigRows {
  connections: Connection[];
  resourceServers: ResourceServer[];
  hooks: Hook[];
  /** Code referenced by `code_id` of the code hooks in `hooks`. */
  hookCode: HookCode[];
  actions: Action[];
  emailProvider: EmailProvider | null;
  branding: Branding | null;
  /** The `default` theme. */
  theme: Theme | null;
  promptSettings: PromptSetting | null;
}

export const emptyConfigRows = (): ConfigRows => ({
  connections: [],
  resourceServers: [],
  hooks: [],
  hookCode: [],
  actions: [],
  emailProvider: null,
  branding: null,
  theme: null,
  promptSettings: null,
});

export type ConfigEntity =
  | "connection"
  | "resourceServer"
  | "hook"
  | "action"
  | "emailProvider"
  | "branding"
  | "theme"
  | "promptSettings";

/** Result of merging a parent chain into one tenant's config. */
export interface ResolvedConfig extends ConfigRows {
  /**
   * Actions that inherited hooks run but that are not published themselves (or
   * give way to another action with the same name). They come along so the hook
   * works, as `platform` rows: they run, but the tenant never sees them.
   */
  hookActions: Action[];
  /**
   * Keys (`<entity>:<key>`) of rows that came from a `platform`-scoped
   * ancestor row: merged so they can run, but hidden from the tenant.
   */
  hidden: string[];
}
