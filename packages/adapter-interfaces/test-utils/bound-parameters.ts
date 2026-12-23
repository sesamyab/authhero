/**
 * Guard against statements that D1 rejects with "too many SQL variables".
 *
 * D1 allows 100 bound parameters per statement. better-sqlite3 allows 32,766,
 * so a test on it passes for a statement that fails in production. Install
 * this on the test's database and such a statement fails there too.
 *
 * It counts what reaches the driver, so it works for any query builder on
 * better-sqlite3 (drizzle, kysely, raw SQL).
 */
export const D1_MAX_BOUND_PARAMETERS = 100;

interface PreparedStatement {
  source: string;
}

interface PreparableDatabase {
  prepare(source: string): PreparedStatement;
}

function countParameters(args: unknown[]): number {
  let count = 0;
  for (const arg of args) {
    // better-sqlite3 takes positional values, arrays of them, or one object
    // of named values.
    if (Array.isArray(arg)) count += arg.length;
    else if (
      typeof arg === "object" &&
      arg !== null &&
      Object.getPrototypeOf(arg) === Object.prototype
    )
      count += Object.keys(arg).length;
    else count += 1;
  }
  return count;
}

/** Make `database` throw when a statement binds more than `max` parameters. */
export function limitBoundParameters(
  database: PreparableDatabase,
  max = D1_MAX_BOUND_PARAMETERS,
): void {
  const prepare = database.prepare.bind(database);
  database.prepare = (source) => {
    const statement = prepare(source);
    for (const method of ["run", "get", "all", "iterate", "bind"]) {
      const original: unknown = Reflect.get(statement, method);
      if (typeof original !== "function") continue;
      Object.defineProperty(statement, method, {
        value: (...args: unknown[]) => {
          const count = countParameters(args);
          if (count > max) {
            throw new Error(
              `Statement binds ${count} parameters, D1 allows ${max}: ${source.slice(0, 200)}`,
            );
          }
          return Reflect.apply(original, statement, args);
        },
      });
    }
    return statement;
  };
}
