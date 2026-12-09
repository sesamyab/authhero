import {
  BrandingAdapter,
  Branding,
  brandingSchema,
} from "@authhero/adapter-interfaces";
import { DynamoDBContext, DynamoDBBaseItem } from "../types";
import { brandingKeys } from "../keys";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getItem, stripDynamoDBFields, removeNullProperties } from "../utils";

interface BrandingItem extends DynamoDBBaseItem {
  tenant_id: string;
  colors?: string; // JSON string
  favicon_url?: string;
  logo_url?: string;
  powered_by_logo_url?: string;
  powered_by_logo_url_dark?: string;
  powered_by_logo_link_url?: string;
  font?: string; // JSON string
  terms_url?: string;
  privacy_url?: string;
  dark_mode?: "dark" | "light" | "auto";
  dark_mode_toggle?: boolean;
}

function toBranding(item: BrandingItem): Branding {
  const { tenant_id, ...rest } = stripDynamoDBFields(item);

  const data = removeNullProperties({
    ...rest,
    colors: item.colors ? JSON.parse(item.colors) : undefined,
    font: item.font ? JSON.parse(item.font) : undefined,
  });

  return brandingSchema.parse(data);
}

export function createBrandingAdapter(ctx: DynamoDBContext): BrandingAdapter {
  return {
    async set(tenantId: string, branding: Branding): Promise<void> {
      const now = new Date().toISOString();

      // `set` receives a partial update (PATCH passes only the fields that
      // were sent), matching the SQL adapters. Write only the supplied
      // attributes in one UpdateItem, so omitted fields keep their stored
      // values and two overlapping saves can't overwrite each other's fields.
      // It upserts: the item is created when missing.
      const fields = Object.entries({
        colors: branding.colors ? JSON.stringify(branding.colors) : undefined,
        favicon_url: branding.favicon_url,
        logo_url: branding.logo_url,
        powered_by_logo_url: branding.powered_by_logo_url,
        powered_by_logo_url_dark: branding.powered_by_logo_url_dark,
        powered_by_logo_link_url: branding.powered_by_logo_link_url,
        font: branding.font ? JSON.stringify(branding.font) : undefined,
        terms_url: branding.terms_url,
        privacy_url: branding.privacy_url,
        dark_mode: branding.dark_mode,
        dark_mode_toggle: branding.dark_mode_toggle,
        entityType: "BRANDING",
        tenant_id: tenantId,
        updated_at: now,
      }).filter(([, value]) => value !== undefined);

      const names: Record<string, string> = { "#created_at": "created_at" };
      const values: Record<string, unknown> = { ":created_at": now };
      const sets = fields.map(([key, value], index) => {
        names[`#f${index}`] = key;
        values[`:v${index}`] = value;
        return `#f${index} = :v${index}`;
      });
      sets.push("#created_at = if_not_exists(#created_at, :created_at)");

      await ctx.client.send(
        new UpdateCommand({
          TableName: ctx.tableName,
          Key: { PK: brandingKeys.pk(tenantId), SK: brandingKeys.sk() },
          UpdateExpression: `SET ${sets.join(", ")}`,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );
    },

    async get(tenantId: string): Promise<Branding | null> {
      const item = await getItem<BrandingItem>(
        ctx,
        brandingKeys.pk(tenantId),
        brandingKeys.sk(),
      );

      if (!item) return null;

      return toBranding(item);
    },
  };
}
