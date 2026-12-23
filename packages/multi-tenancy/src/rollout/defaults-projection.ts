import {
  Action,
  DataAdapters,
  Connection,
  ResourceServer,
  Hook,
  HookCode,
  EmailProvider,
  Branding,
  PromptSetting,
  Theme,
  UniversalLoginTemplate,
  actionInsertSchema,
  connectionInsertSchema,
  hookCodeInsertSchema,
  resourceServerInsertSchema,
  hookInsertSchema,
  fetchAll,
  isRetiredHookTrigger,
} from "authhero";
import { isInheritableHook } from "../inheritance/scope";
import {
  SUPERSEDED,
  beginHookSet,
  buildHookSetManifest,
  createHookSetGuard,
  findStoredHookCopies,
  removeWithdrawnHooks,
} from "./withdrawn-hooks";
import type {
  HookSetManifest,
  HookSetStart,
  WithdrawnHooksOutcome,
} from "./withdrawn-hooks";

/**
 * Which control plane entities to project into a tenant's own database. Every
 * entity defaults to `true`.
 *
 * The projected rows are the same set the runtime fallback
 * (`withRuntimeFallback`) reads from the control plane tenant: connections,
 * `is_system` resource servers, `inheritable` hooks and the email provider.
 * `branding`, the `default` theme, the universal login template and
 * `promptSettings` are projected too so a WFP tenant can render the control
 * plane's look: the runtime fallback merges branding into the tenant's own
 * field by field, and uses the theme and template when the tenant has none.
 */
export interface DefaultsProjectionEntities {
  connections?: boolean;
  resourceServers?: boolean;
  /** Inheritable hooks, with the actions and hook code they run. */
  hooks?: boolean;
  emailProvider?: boolean;
  branding?: boolean;
  /** The control plane's `default` theme. */
  themes?: boolean;
  universalLoginTemplate?: boolean;
  promptSettings?: boolean;
}

/** Entity flags resolved to concrete booleans (all defaulted to `true`). */
export interface ResolvedDefaultsEntities {
  connections: boolean;
  resourceServers: boolean;
  hooks: boolean;
  emailProvider: boolean;
  branding: boolean;
  themes: boolean;
  universalLoginTemplate: boolean;
  promptSettings: boolean;
}

export function resolveDefaultsEntities(
  entities: DefaultsProjectionEntities = {},
): ResolvedDefaultsEntities {
  return {
    connections: entities.connections ?? true,
    resourceServers: entities.resourceServers ?? true,
    hooks: entities.hooks ?? true,
    emailProvider: entities.emailProvider ?? true,
    branding: entities.branding ?? true,
    themes: entities.themes ?? true,
    universalLoginTemplate: entities.universalLoginTemplate ?? true,
    promptSettings: entities.promptSettings ?? true,
  };
}

/**
 * The control plane defaults as plain data — the result of reading them off a
 * control plane adapter. This is also the non-key half of the wire payload
 * (`ControlPlaneDefaultsPayload`), so the same `writeControlPlaneDefaults` path
 * serves both the in-process projection and the apply-a-payload path.
 */
export interface ProjectableDefaults {
  connections: Connection[];
  resourceServers: ResourceServer[];
  hooks: Hook[];
  /**
   * The actions and hook code that inheritable hooks run, secrets included.
   * Optional so older payloads still parse.
   */
  actions?: Action[];
  hookCode?: HookCode[];
  /**
   * States that `hooks`, `actions` and `hookCode` are the full set, and when it
   * was read. Without it nothing is removed: older senders don't write it.
   */
  hookSet?: HookSetManifest;
  emailProvider: EmailProvider | null;
  branding: Branding | null;
  /** The `default` theme. Optional so older payloads still parse. */
  theme?: Theme | null;
  universalLoginTemplate?: UniversalLoginTemplate | null;
  promptSettings: PromptSetting | null;
}

export interface DefaultsProjectionConfig {
  /**
   * The control plane tenant id. Projected rows are written into the target
   * tenant's database under THIS id, so the existing runtime fallback resolves
   * them exactly as it does in a shared database.
   */
  controlPlaneTenantId: string;

  /**
   * Adapters for reading the control plane tenant's rows. Secrets are returned
   * decrypted (this should be the encrypted adapter), and are re-encrypted at
   * rest by the target adapter on write.
   */
  getControlPlaneAdapters: () => Promise<DataAdapters>;

  /**
   * Adapters for the target tenant's own database. For a WFP tenant this is the
   * adapter over the tenant's D1, ideally wrapped with a key ring that tags
   * control-plane-tenant rows with a control-plane-only key id so the tenant
   * operator cannot read the inherited secrets. Never the control plane's own
   * database: hooks that are no longer shared are removed from this one.
   */
  getAdapters: (tenantId: string) => Promise<DataAdapters>;

  /** Which entities to project. All default to true. */
  entities?: DefaultsProjectionEntities;

  /**
   * When false (default) the first failing entity throws, so a pilot rollout
   * fails loudly. When true, every entity is attempted and errors are collected
   * into the result instead.
   */
  continueOnError?: boolean;
}

export interface EntityProjectionOutcome {
  /** Rows created or updated. */
  upserted: number;
  /** Non-fatal errors, populated only when `continueOnError` is true. */
  errors: string[];
}

export interface DefaultsProjectionResult {
  tenantId: string;
  connections: EntityProjectionOutcome;
  resourceServers: EntityProjectionOutcome;
  hooks: EntityProjectionOutcome;
  /** The actions and hook code that the projected hooks run. */
  hookCode: EntityProjectionOutcome;
  /**
   * The copies removed because the control plane no longer shares them, or why
   * none were. Absent when hooks are not projected.
   */
  withdrawnHooks?: WithdrawnHooksOutcome;
  emailProvider: EntityProjectionOutcome;
  branding: EntityProjectionOutcome;
  themes: EntityProjectionOutcome;
  universalLoginTemplate: EntityProjectionOutcome;
  promptSettings: EntityProjectionOutcome;
}

export function emptyOutcome(): EntityProjectionOutcome {
  return { upserted: 0, errors: [] };
}

export function emptyResult(tenantId: string): DefaultsProjectionResult {
  return {
    tenantId,
    connections: emptyOutcome(),
    resourceServers: emptyOutcome(),
    hooks: emptyOutcome(),
    hookCode: emptyOutcome(),
    emailProvider: emptyOutcome(),
    branding: emptyOutcome(),
    themes: emptyOutcome(),
    universalLoginTemplate: emptyOutcome(),
    promptSettings: emptyOutcome(),
  };
}

/** The theme id the universal login renders with. */
const DEFAULT_THEME_ID = "default";

/** The hooks that are projected: inheritable, and on a trigger that exists. */
function isProjectedHook(hook: Hook): boolean {
  return isInheritableHook(hook) && !isRetiredHookTrigger(hook.trigger_id);
}

/** The ids of the actions and hook code that the projected hooks run. */
function projectedCodeIds(hooks: Hook[]): Set<string> {
  const ids = new Set<string>();
  for (const hook of hooks) {
    if (isProjectedHook(hook) && "code_id" in hook) ids.add(hook.code_id);
  }
  return ids;
}

/**
 * Reads the actions and hook code that the inheritable hooks among `hooks` run.
 * No other control plane code is read, so none can reach a tenant's database.
 */
export async function readProjectedHookCode(
  cp: DataAdapters,
  cpId: string,
  hooks: Hook[],
): Promise<Required<Pick<ProjectableDefaults, "actions" | "hookCode">>> {
  const actions: Action[] = [];
  const hookCode: HookCode[] = [];
  for (const id of projectedCodeIds(hooks)) {
    const action = await cp.actions.get(cpId, id);
    if (action) {
      actions.push(action);
      continue;
    }
    const code = await cp.hookCode.get(cpId, id);
    if (code) hookCode.push(code);
  }
  return { actions, hookCode };
}

/**
 * Reads everything a sync sends: the defaults, the code of the shared hooks and
 * the statement that the hooks and code are complete.
 */
export async function readProjectableDefaults(
  cp: DataAdapters,
  cpId: string,
  project: ResolvedDefaultsEntities,
): Promise<ProjectableDefaults> {
  // Before the read: a change made while reading must not look included.
  const readAt = new Date().toISOString();
  const defaults = await readControlPlaneDefaults(cp, cpId, project);
  const code = await readProjectedHookCode(cp, cpId, defaults.hooks);
  const hookSet = project.hooks
    ? await buildHookSetManifest(cp, cpId, readAt, defaults.hooks, code)
    : undefined;
  return { ...defaults, ...code, ...(hookSet ? { hookSet } : {}) };
}

/**
 * Runs `op`, routing any failure either to a thrown error (loud, default) or to
 * the outcome's `errors` array (when `continueOnError`).
 */
export async function attempt(
  outcome: EntityProjectionOutcome,
  label: string,
  continueOnError: boolean,
  op: () => Promise<void>,
): Promise<void> {
  try {
    await op();
  } catch (error) {
    const message = `${label}: ${error instanceof Error ? error.message : String(error)}`;
    if (!continueOnError) {
      throw new Error(message, { cause: error });
    }
    outcome.errors.push(message);
  }
}

/**
 * Reads the control plane's defaults off `cp` into plain data. Returns the full
 * (unfiltered) set; the `is_system` / `inheritable` filters are applied on the
 * write side so reads stay uniform. Entities whose flag is false are skipped
 * (empty array / null) so callers don't pay for rows they won't write.
 */
export async function readControlPlaneDefaults(
  cp: DataAdapters,
  cpId: string,
  project: ResolvedDefaultsEntities,
): Promise<ProjectableDefaults> {
  const connections = project.connections
    ? await fetchAll<Connection>(
        (params) => cp.connections.list(cpId, params),
        "connections",
        { cursorField: "id", pageSize: 100 },
      )
    : [];

  const resourceServers = project.resourceServers
    ? await fetchAll<ResourceServer>(
        (params) => cp.resourceServers.list(cpId, params),
        "resource_servers",
        { cursorField: "id", pageSize: 100 },
      )
    : [];

  const hooks = project.hooks
    ? await fetchAll<Hook>((params) => cp.hooks.list(cpId, params), "hooks", {
        cursorField: "hook_id",
        pageSize: 100,
      })
    : [];

  const emailProvider = project.emailProvider
    ? ((await cp.emailProviders.get(cpId)) ?? null)
    : null;
  const branding = project.branding
    ? ((await cp.branding.get(cpId)) ?? null)
    : null;
  const theme = project.themes
    ? ((await cp.themes.get(cpId, DEFAULT_THEME_ID)) ?? null)
    : null;
  const universalLoginTemplate = project.universalLoginTemplate
    ? ((await cp.universalLoginTemplates.get(cpId)) ?? null)
    : null;
  const promptSettings = project.promptSettings
    ? ((await cp.promptSettings.get(cpId)) ?? null)
    : null;

  return {
    connections,
    resourceServers,
    hooks,
    emailProvider,
    branding,
    theme,
    universalLoginTemplate,
    promptSettings,
  };
}

/**
 * Writes the shared hooks and the code they run, then removes the copies of
 * those the control plane no longer sends.
 */
async function writeHooks(
  data: ProjectableDefaults,
  target: DataAdapters,
  cpId: string,
  continueOnError: boolean,
  result: DefaultsProjectionResult,
): Promise<void> {
  const errorsBefore =
    result.hooks.errors.length + result.hookCode.errors.length;

  const set: { start: HookSetStart; stored: Hook[] } = {
    start: { status: "unverified", reason: "the hook set could not be read" },
    stored: [],
  };
  await attempt(result.hooks, "hook set", continueOnError, async () => {
    set.start = await beginHookSet(data, target, cpId);
    // Before the hooks are written: one that points at new code no longer leads
    // to the code it ran until now.
    if (set.start.status === "complete") {
      set.stored = await findStoredHookCopies(target, cpId);
    }
  });
  const { start, stored } = set;
  if (start.status === "outdated") {
    // Writing it would bring back hooks that were withdrawn since.
    result.withdrawnHooks = { hooks: 0, code: 0, skipped: start.reason };
    console.warn(`defaults projection: hooks not applied, ${start.reason}`);
    return;
  }

  const isCurrent =
    start.status === "complete"
      ? createHookSetGuard(target, cpId, start.hookSet)
      : async () => true;

  // Code before the hooks that run it. A payload is filtered here as well, so
  // only code that a projected hook points at is stored. Empty secrets are
  // written out: leaving them away would keep the ones stored earlier.
  const codeIds = projectedCodeIds(data.hooks);
  for (const action of data.actions ?? []) {
    if (!codeIds.has(action.id)) continue;
    await attempt(
      result.hookCode,
      `action ${action.id}`,
      continueOnError,
      async () => {
        const insert = {
          ...actionInsertSchema.parse(action),
          secrets: action.secrets ?? [],
        };
        const existing = await target.actions.get(cpId, action.id);
        if (!(await isCurrent())) return;
        if (existing) {
          await target.actions.update(cpId, action.id, insert);
        } else {
          await target.actions.create(cpId, insert, {
            importMetadata: { id: action.id },
          });
        }
        result.hookCode.upserted += 1;
      },
    );
  }
  for (const code of data.hookCode ?? []) {
    if (!codeIds.has(code.id)) continue;
    await attempt(
      result.hookCode,
      `hook_code ${code.id}`,
      continueOnError,
      async () => {
        const insert = {
          ...hookCodeInsertSchema.parse(code),
          secrets: code.secrets ?? {},
        };
        const existing = await target.hookCode.get(cpId, code.id);
        if (!(await isCurrent())) return;
        if (existing) {
          await target.hookCode.update(cpId, code.id, insert);
        } else {
          await target.hookCode.create(cpId, insert, {
            importMetadata: { id: code.id },
          });
        }
        result.hookCode.upserted += 1;
      },
    );
  }

  for (const hook of data.hooks) {
    if (!isInheritableHook(hook) || !hook.hook_id) continue;
    if (isRetiredHookTrigger(hook.trigger_id)) {
      console.warn(
        `defaults projection: skipping hook ${hook.hook_id} bound to the removed trigger ${hook.trigger_id}`,
      );
      continue;
    }
    await attempt(
      result.hooks,
      `hook ${hook.hook_id}`,
      continueOnError,
      async () => {
        const insert = hookInsertSchema.parse(hook);
        const existing = await target.hooks.get(cpId, hook.hook_id!);
        if (!(await isCurrent())) return;
        if (existing) {
          await target.hooks.update(cpId, hook.hook_id!, insert);
        } else {
          await target.hooks.create(cpId, insert);
        }
        result.hooks.upserted += 1;
      },
    );
  }

  if (start.status !== "complete") {
    result.withdrawnHooks = { hooks: 0, code: 0, skipped: start.reason };
    return;
  }
  if (
    result.hooks.errors.length + result.hookCode.errors.length >
    errorsBefore
  ) {
    result.withdrawnHooks = {
      hooks: 0,
      code: 0,
      skipped: "not every hook and its code could be written",
    };
    return;
  }
  if (!(await isCurrent())) {
    result.withdrawnHooks = { hooks: 0, code: 0, skipped: SUPERSEDED };
    return;
  }
  result.withdrawnHooks = await removeWithdrawnHooks({
    stored,
    hookSet: start.hookSet,
    target,
    cpId,
    isCurrent,
    attempt: (entity, label, op) =>
      attempt(result[entity], label, continueOnError, op),
  });
}

/**
 * Writes `data` into `target` under `cpId`, upserting each row by its stable id
 * so re-runs converge. Resource servers are filtered to `is_system` and hooks
 * to `inheritable` — the same set the runtime fallback reads — so passing the
 * full (unfiltered) read result here is safe. `result` is mutated in place.
 *
 * When `data.hookSet` states that the hooks and their code are complete, the
 * copies of hooks and code that are no longer in it are removed, once all of
 * them are written. Nothing is removed for any other entity.
 */
export async function writeControlPlaneDefaults(
  data: ProjectableDefaults,
  target: DataAdapters,
  cpId: string,
  project: ResolvedDefaultsEntities,
  continueOnError: boolean,
  result: DefaultsProjectionResult,
): Promise<void> {
  if (project.connections) {
    for (const connection of data.connections) {
      const id = connection.id;
      if (!id) continue;
      await attempt(
        result.connections,
        `connection ${id}`,
        continueOnError,
        async () => {
          const insert = connectionInsertSchema.parse(connection);
          const existing = await target.connections.get(cpId, id);
          if (existing) {
            await target.connections.update(cpId, id, insert);
          } else {
            await target.connections.create(cpId, insert);
          }
          result.connections.upserted += 1;
        },
      );
    }
  }

  if (project.resourceServers) {
    for (const rs of data.resourceServers) {
      if (!rs.is_system || !rs.id) continue;
      await attempt(
        result.resourceServers,
        `resource_server ${rs.id}`,
        continueOnError,
        async () => {
          const insert = resourceServerInsertSchema.parse(rs);
          const existing = await target.resourceServers.get(cpId, rs.id!);
          if (existing) {
            await target.resourceServers.update(cpId, rs.id!, insert);
          } else {
            await target.resourceServers.create(cpId, insert);
          }
          result.resourceServers.upserted += 1;
        },
      );
    }
  }

  if (project.hooks) {
    await writeHooks(data, target, cpId, continueOnError, result);
  }

  if (project.emailProvider && data.emailProvider) {
    await attempt(
      result.emailProvider,
      "email_provider",
      continueOnError,
      async () => {
        const provider = data.emailProvider!;
        const existing = await target.emailProviders.get(cpId);
        if (existing) {
          await target.emailProviders.update(cpId, provider);
        } else {
          await target.emailProviders.create(cpId, provider);
        }
        result.emailProvider.upserted += 1;
      },
    );
  }

  if (project.branding && data.branding) {
    await attempt(result.branding, "branding", continueOnError, async () => {
      await target.branding.set(cpId, data.branding!);
      result.branding.upserted += 1;
    });
  }

  if (project.themes && data.theme) {
    await attempt(result.themes, "theme", continueOnError, async () => {
      const { themeId: _themeId, ...theme } = data.theme!;
      const existing = await target.themes.get(cpId, DEFAULT_THEME_ID);
      if (existing) {
        await target.themes.update(cpId, DEFAULT_THEME_ID, theme);
      } else {
        await target.themes.create(cpId, theme, DEFAULT_THEME_ID);
      }
      result.themes.upserted += 1;
    });
  }

  if (project.universalLoginTemplate && data.universalLoginTemplate) {
    await attempt(
      result.universalLoginTemplate,
      "universal_login_template",
      continueOnError,
      async () => {
        await target.universalLoginTemplates.set(
          cpId,
          data.universalLoginTemplate!,
        );
        result.universalLoginTemplate.upserted += 1;
      },
    );
  }

  if (project.promptSettings && data.promptSettings) {
    await attempt(
      result.promptSettings,
      "prompt_settings",
      continueOnError,
      async () => {
        await target.promptSettings.set(cpId, data.promptSettings!);
        result.promptSettings.upserted += 1;
      },
    );
  }
}

/**
 * Projects the control plane tenant's inheritable defaults into a single target
 * tenant's database, writing the rows under the control plane tenant id so the
 * existing runtime fallback resolves them with no read-path change.
 *
 * Idempotent: every row is upserted by its stable id, so re-running the
 * projection (a re-sync, or a later rollout) converges rather than duplicating.
 */
export async function projectControlPlaneDefaults(
  config: DefaultsProjectionConfig,
  targetTenantId: string,
): Promise<DefaultsProjectionResult> {
  const {
    controlPlaneTenantId: cpId,
    getControlPlaneAdapters,
    getAdapters,
    entities,
    continueOnError = false,
  } = config;

  const project = resolveDefaultsEntities(entities);

  const cp = await getControlPlaneAdapters();
  const data = await readProjectableDefaults(cp, cpId, project);
  const target = await getAdapters(targetTenantId);

  const result = emptyResult(targetTenantId);
  await writeControlPlaneDefaults(
    data,
    target,
    cpId,
    project,
    continueOnError,
    result,
  );

  return result;
}
