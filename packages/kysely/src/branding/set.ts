import { Branding } from "@authhero/adapter-interfaces";
import { Kysely } from "kysely";
import { Database } from "../db";
import { enforceToSql } from "../utils/configInheritance";

export function set(db: Kysely<Database>) {
  return async (tenant_id: string, branding: Branding) => {
    const { colors, font, enforce, dark_mode_toggle, ...rest } = branding;
    // SQLite/MySQL have no boolean type: store 0/1, and leave it untouched
    // when the caller didn't send it.
    // `null` unsets it.
    const darkModeToggle =
      dark_mode_toggle === undefined || dark_mode_toggle === null
        ? dark_mode_toggle
        : dark_mode_toggle
          ? 1
          : 0;

    // Auth0 allows page_background to be either a hex string or a gradient
    // object. Persist gradient fields only when an object is provided.
    const pageBackground = colors?.page_background;
    const gradient =
      pageBackground && typeof pageBackground === "object"
        ? pageBackground
        : undefined;

    const values = {
      ...rest,
      colors_primary: colors?.primary,
      colors_page_background_type: gradient?.type,
      colors_page_background_start: gradient?.start,
      colors_page_background_end: gradient?.end,
      colors_page_background_angle_dev: gradient?.angle_deg,
      font_url: font?.url,
      enforce: enforceToSql(enforce),
      dark_mode_toggle: darkModeToggle,
    };

    try {
      await db
        .insertInto("branding")
        .values({ ...values, tenant_id })
        .execute();
    } catch (error) {
      // An empty update (e.g. a PATCH of `{}` when only the theme changed)
      // would compile to `UPDATE ... SET WHERE`. If the insert failed because
      // the row exists there is nothing to do; otherwise it failed for
      // another reason, so report that.
      if (Object.values(values).every((value) => value === undefined)) {
        const existing = await db
          .selectFrom("branding")
          .select("tenant_id")
          .where("tenant_id", "=", tenant_id)
          .executeTakeFirst();
        if (existing) return;
        throw error;
      }

      await db
        .updateTable("branding")
        .set(values)
        .where("tenant_id", "=", tenant_id)
        .execute();
    }
  };
}
