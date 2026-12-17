import {
  DataAdapters,
  DirectoryProvisioning,
} from "@authhero/adapter-interfaces";
import { addRequestScopedDedup } from "../request-scoped-dedup";

/**
 * The data of one run of a sync. Every user it creates or updates goes
 * through the user hooks, which read the tenant's hooks and connections, and
 * the connection's provisioning (`isDirectoryProvisioned`), again for each
 * user: four queries per user for the same answer. They are read once per run
 * instead, as a request reads them once. A change to the hooks applies from
 * the next run, as one to a cached configuration does from the next request.
 */
export function withRunScopedReads(data: DataAdapters): DataAdapters {
  // Writes to these entities clear their reads; the sync makes none.
  const deduped = addRequestScopedDedup(data, {
    dedupEntities: ["hooks", "connections"],
  });
  const provisionings = data.directoryProvisionings;
  if (!provisionings) return deduped;

  // Only `get`: the sync itself writes the provisioning (its lease, state and
  // groups), and reads those back. `get` answers whether the connection is
  // provisioned, which a run doesn't change: one that is deleted meanwhile
  // loses its lease and stops.
  const gets = new Map<string, Promise<DirectoryProvisioning | null>>();
  const get: typeof provisionings.get = (tenant_id, connection_id) => {
    const key = JSON.stringify([tenant_id, connection_id]);
    let found = gets.get(key);
    if (!found) {
      found = provisionings.get(tenant_id, connection_id);
      found.catch(() => gets.delete(key));
      gets.set(key, found);
    }
    return found;
  };
  // Every other method is called on the adapter itself, so that a
  // class-based one keeps its private fields.
  const memoized = new Proxy(provisionings, {
    get(target, property) {
      if (property === "get") return get;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...deduped, directoryProvisionings: memoized };
}
