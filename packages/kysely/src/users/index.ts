import { Kysely } from "kysely";
import { create } from "./create";
import { createMany } from "./createMany";
import { get } from "./get";
import { getConnectionsByIds } from "./getConnectionsByIds";
import { list } from "./list";
import { remove } from "./remove";
import { update } from "./update";
import { unlink } from "./unlink";
import { Database, databaseOptions } from "../db";
import { UserDataAdapter } from "@authhero/adapter-interfaces";

export function createUsersAdapter(
  db: Kysely<Database>,
  options?: databaseOptions,
): UserDataAdapter {
  const createFn = create(db);
  return {
    create: createFn,
    rawCreate: createFn,
    createMany: createMany(db),
    remove: remove(db, options),
    get: get(db),
    getConnectionsByIds: getConnectionsByIds(db),
    list: list(db),
    update: update(db),
    // TODO - think about this more when other issues fixed
    unlink: unlink(db),
  };
}
