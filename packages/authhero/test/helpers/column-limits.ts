import type {
  DataAdapters,
  LoginSessionsAdapter,
} from "@authhero/adapter-interfaces";

// The specs run on SQLite, which ignores column lengths, while MySQL refuses
// the insert. This is the narrowest of the login_sessions.csrf_token columns.
const CSRF_TOKEN_MAX_LENGTH = 21;

/**
 * Fail any login session the app creates that would not fit the database.
 * Proxies rather than copies, as specs replace adapters on `env.data` later.
 */
export function withColumnLimits(data: DataAdapters): DataAdapters {
  return new Proxy(data, {
    get(adapters, name) {
      if (name !== "loginSessions") return Reflect.get(adapters, name);

      return new Proxy(adapters.loginSessions, {
        get(sessions, method) {
          if (method !== "create") return Reflect.get(sessions, method);

          const create: LoginSessionsAdapter["create"] = async (
            tenantId,
            session,
          ) => {
            if (session.csrf_token.length > CSRF_TOKEN_MAX_LENGTH) {
              throw new Error(
                `login_sessions.csrf_token holds ${CSRF_TOKEN_MAX_LENGTH} characters, got ${session.csrf_token.length}`,
              );
            }
            return sessions.create(tenantId, session);
          };
          return create;
        },
      });
    },
  });
}
