import { HandlerConfig, ProxyRoute } from "@authhero/adapter-interfaces";
import { isBlank, SECRET_MASK, secretHint } from "./connection-secrets";
import { CONTROL_PLANE_SYNC_EVENT_PREFIX } from "./control-plane-sync-events";

/**
 * Write-only values in proxy route handler options:
 *
 * - `basic_auth` → `options.password`, returned as `options.password_hint`;
 * - `headers` → the values of `options.request`, the headers added to the
 *   request sent upstream, returned as `options.request_hint`
 *   (`{ [name]: hint }`). Response headers are sent to every visitor, so they
 *   are returned as stored.
 *
 * A write keeps a stored value when it leaves it out, sends it blank, or
 * sends a value carrying the mask (a hint copied back). For `request`, leaving
 * the whole map out keeps every stored header; a map that is sent lists the
 * headers to add, and a header in it with a blank value keeps its stored
 * value.
 *
 * A kept value comes from the stored handler at the same position among the
 * handlers of its type. When the write has a different number of handlers of
 * that type than are stored, or sends a hint that does not match that stored
 * value, the value cannot be matched to a stored handler and must be provided
 * again.
 *
 * Kept request header values must be provided again when the write changes
 * where the request is sent: the options of any handler that is not one of
 * the middleware types below (`http`, `service_binding`, `dispatch_namespace`,
 * `redirect`, and any handler type unknown here).
 */
const MIDDLEWARE_TYPES: ReadonlySet<string> = new Set([
  "basic_auth",
  "cache",
  "cors",
  "forwarded_headers",
  "headers",
  "rewrite_cookies",
  "rewrite_location",
  "static",
]);

const PASSWORD = "password";
const PASSWORD_HINT = "password_hint";
const REQUEST = "request";
const REQUEST_HINT = "request_hint";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** True when a write leaves the stored value in place. */
function keepsStored(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    isBlank(value) ||
    (typeof value === "string" && value.includes(SECRET_MASK))
  );
}

function hint(value: unknown): string {
  return secretHint(value) ?? SECRET_MASK;
}

function isMasked(value: unknown): boolean {
  return typeof value === "string" && value.includes(SECRET_MASK);
}

/**
 * The stored value a kept write resolves to, or undefined when there is none.
 * A hint that was sent must be the hint of that stored value.
 */
function resolveKept(sent: unknown, storedValue: unknown): unknown {
  if (!hasValue(storedValue)) return undefined;
  if (isMasked(sent) && sent !== hint(storedValue)) return undefined;
  return storedValue;
}

export function redactProxyRouteHandler(handler: HandlerConfig): HandlerConfig {
  const options = handler.options ?? {};
  if (handler.type === "basic_auth") {
    const { [PASSWORD]: password, [PASSWORD_HINT]: _hint, ...rest } = options;
    return {
      ...handler,
      options: hasValue(password)
        ? { ...rest, [PASSWORD_HINT]: hint(password) }
        : rest,
    };
  }
  if (handler.type === "headers") {
    const { [REQUEST]: request, [REQUEST_HINT]: _hint, ...rest } = options;
    if (!isRecord(request)) return { ...handler, options: rest };
    const hints: Record<string, string> = {};
    for (const [name, value] of Object.entries(request)) {
      hints[name] = hint(value);
    }
    return { ...handler, options: { ...rest, [REQUEST_HINT]: hints } };
  }
  return handler;
}

/** The route as returned by the management API. */
export function redactProxyRoute<T extends Pick<ProxyRoute, "handlers">>(
  route: T,
): T {
  return { ...route, handlers: route.handlers.map(redactProxyRouteHandler) };
}

function findHeader(
  headers: Record<string, unknown>,
  name: string,
): unknown | undefined {
  if (name in headers) return headers[name];
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/**
 * Pairs the n-th incoming handler of a type with the n-th stored one. A type
 * whose handler count differs from the stored count cannot be paired, so its
 * handlers get no stored handler (`ambiguous`).
 */
function pairHandlers(
  incoming: HandlerConfig[],
  stored: HandlerConfig[],
): { before: HandlerConfig | undefined; ambiguous: boolean }[] {
  const count = (handlers: HandlerConfig[], type: string) =>
    handlers.filter((h) => h.type === type).length;
  const seen = new Map<string, number>();
  return incoming.map((handler) => {
    const n = seen.get(handler.type) ?? 0;
    seen.set(handler.type, n + 1);
    const storedCount = count(stored, handler.type);
    if (storedCount > 0 && storedCount !== count(incoming, handler.type)) {
      return { before: undefined, ambiguous: true };
    }
    return {
      before: stored.filter((s) => s.type === handler.type)[n],
      ambiguous: false,
    };
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** The fields of `next` that change where the request is sent. */
function destinationChanges(
  next: HandlerConfig[],
  stored: HandlerConfig[],
): string[] {
  const nextTargets = next
    .map((handler, index) => ({ handler, index }))
    .filter(({ handler }) => !MIDDLEWARE_TYPES.has(handler.type));
  const storedTargets = stored.filter((h) => !MIDDLEWARE_TYPES.has(h.type));

  const changed: string[] = [];
  const count = Math.max(nextTargets.length, storedTargets.length);
  for (let i = 0; i < count; i++) {
    const current = nextTargets[i];
    const before = storedTargets[i];
    if (!current) {
      changed.push("handlers");
      continue;
    }
    const path = `handlers[${current.index}]`;
    if (!before || before.type !== current.handler.type) {
      changed.push(`${path}.type`);
      continue;
    }
    const nextOptions = current.handler.options ?? {};
    const storedOptions = before.options ?? {};
    const keys = new Set([
      ...Object.keys(nextOptions),
      ...Object.keys(storedOptions),
    ]);
    for (const key of keys) {
      if (!sameValue(nextOptions[key], storedOptions[key])) {
        changed.push(`${path}.options.${key}`);
      }
    }
  }
  return changed;
}

export type ProxyRouteHandlersMergeResult =
  | { handlers: HandlerConfig[] }
  | { missing: string[]; changed: string[] };

/**
 * Applies the write-only rules to the handlers of a create (`stored` empty)
 * or an update. Returns the handlers to store, or the kept values that must be
 * provided again because the write changes where they are sent.
 */
export function mergeProxyRouteHandlers(
  incoming: HandlerConfig[],
  stored: HandlerConfig[] = [],
): ProxyRouteHandlersMergeResult {
  const paired = pairHandlers(incoming, stored);
  const kept: string[] = [];
  // Kept values that cannot be matched to a stored handler.
  const unresolved: string[] = [];
  const storedHas = (
    type: string,
    check: (options: Record<string, unknown>) => boolean,
  ) => stored.some((h) => h.type === type && check(h.options ?? {}));
  const passwordStored = storedHas("basic_auth", (o) => hasValue(o[PASSWORD]));
  const requestStored = storedHas(
    "headers",
    (o) => isRecord(o[REQUEST]) && Object.keys(o[REQUEST]).length > 0,
  );

  const handlers = incoming.map((handler, index): HandlerConfig => {
    const { before: pair, ambiguous } = paired[index] ?? {
      before: undefined,
      ambiguous: false,
    };
    const before = pair?.options ?? {};
    const options = { ...(handler.options ?? {}) };
    const path = `handlers[${index}].options`;

    if (handler.type === "basic_auth") {
      const passwordHint = options[PASSWORD_HINT];
      delete options[PASSWORD_HINT];
      const password = options[PASSWORD];
      if (keepsStored(password)) {
        delete options[PASSWORD];
        // A hint sent back from a read identifies the stored value it stands for.
        const sent = isMasked(password) ? password : passwordHint;
        const storedPassword = resolveKept(sent, before[PASSWORD]);
        if (storedPassword !== undefined) {
          options[PASSWORD] = storedPassword;
        } else if ((ambiguous && passwordStored) || isMasked(sent)) {
          unresolved.push(`${path}.${PASSWORD}`);
        }
      }
    }

    if (handler.type === "headers") {
      const requestHint = options[REQUEST_HINT];
      delete options[REQUEST_HINT];
      const storedRequest = isRecord(before[REQUEST]) ? before[REQUEST] : {};
      const request = options[REQUEST];
      if (request === undefined) {
        // Hints sent back from a read must match the stored values they
        // stand for.
        const mismatched = Object.entries(
          isRecord(requestHint) ? requestHint : {},
        ).filter(
          ([name, sent]) =>
            resolveKept(sent, findHeader(storedRequest, name)) === undefined,
        );
        if (ambiguous && requestStored) {
          unresolved.push(`${path}.${REQUEST}`);
        } else if (mismatched.length > 0) {
          for (const [name] of mismatched) {
            unresolved.push(`${path}.${REQUEST}.${name}`);
          }
        } else if (Object.keys(storedRequest).length > 0) {
          options[REQUEST] = { ...storedRequest };
          for (const name of Object.keys(storedRequest)) {
            kept.push(`${path}.${REQUEST}.${name}`);
          }
        }
      } else if (isRecord(request)) {
        const resolved: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(request)) {
          if (!keepsStored(value)) {
            resolved[name] = value;
            continue;
          }
          const storedValue = resolveKept(
            value,
            findHeader(storedRequest, name),
          );
          if (storedValue !== undefined) {
            resolved[name] = storedValue;
            kept.push(`${path}.${REQUEST}.${name}`);
          } else if ((ambiguous && requestStored) || isMasked(value)) {
            unresolved.push(`${path}.${REQUEST}.${name}`);
          }
        }
        options[REQUEST] = resolved;
      }
    }

    return { ...handler, options };
  });

  if (unresolved.length > 0) {
    return { missing: unresolved, changed: ["handlers"] };
  }

  if (kept.length > 0) {
    const changed = destinationChanges(handlers, stored);
    if (changed.length > 0) return { missing: kept, changed };
  }

  return { handlers };
}

function isHandlerConfig(value: unknown): value is HandlerConfig {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    (value.options === undefined || isRecord(value.options))
  );
}

/**
 * A `controlplane.sync.*` payload as a management API read may show it: the
 * write-only handler values of a proxy route replaced by hints. A payload that
 * is not a proxy route is left out, since nothing else is known to be safe.
 */
function redactSyncPayload(
  payload: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!payload) return undefined;
  const { handlers } = payload;
  if (!Array.isArray(handlers) || !handlers.every(isHandlerConfig)) {
    return undefined;
  }
  return { ...payload, handlers: handlers.map(redactProxyRouteHandler) };
}

/**
 * Outbox rows as the management API returns them. A `controlplane.sync.*`
 * row carries the full entity, because it is what replicates the entity to
 * the control plane; reads get the redacted form.
 */
export function redactOutboxEventForRead<
  T extends {
    event_type: string;
    target: {
      before?: Record<string, unknown>;
      after?: Record<string, unknown>;
    };
  },
>(event: T): T {
  if (!event.event_type.startsWith(CONTROL_PLANE_SYNC_EVENT_PREFIX)) {
    return event;
  }
  const { before, after, ...target } = event.target;
  const redactedBefore = redactSyncPayload(before);
  const redactedAfter = redactSyncPayload(after);
  return {
    ...event,
    target: {
      ...target,
      ...(redactedBefore ? { before: redactedBefore } : {}),
      ...(redactedAfter ? { after: redactedAfter } : {}),
    },
  };
}
