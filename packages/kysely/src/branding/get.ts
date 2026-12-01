import { Kysely } from "kysely";
import { removeNullProperties } from "../helpers/remove-nulls";
import { Branding } from "@authhero/adapter-interfaces";
import { Database } from "../db";
import { enforceFromSql } from "../utils/configInheritance";

export function get(db: Kysely<Database>) {
  return async (tenant_id: string): Promise<Branding | null> => {
    const [branding] = await db
      .selectFrom("branding")
      .where("branding.tenant_id", "=", tenant_id)
      .selectAll()
      .execute();

    if (!branding) {
      return null;
    }

    const {
      tenant_id: _,
      colors_primary,
      colors_page_background_type,
      colors_page_background_start,
      colors_page_background_end,
      colors_page_background_angle_dev,
      font_url,
      enforce,
      dark_mode_toggle,
      ...rest
    } = branding;

    return removeNullProperties({
      ...rest,
      colors: {
        primary: colors_primary,
        page_background: {
          type: colors_page_background_type,
          start: colors_page_background_start,
          end: colors_page_background_end,
          angle_deg: colors_page_background_angle_dev,
        },
      },
      font: font_url ? { url: font_url } : undefined,
      enforce: enforceFromSql(enforce as number | null | undefined),
      dark_mode_toggle:
        dark_mode_toggle === null || dark_mode_toggle === undefined
          ? undefined
          : Boolean(dark_mode_toggle),
    });
  };
}
