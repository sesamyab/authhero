import {
  BrandingAdapter,
  Branding,
  brandingSchema,
} from "@authhero/adapter-interfaces";
import { DynamoDBContext, DynamoDBBaseItem } from "../types";
import { brandingKeys } from "../keys";
import {
  getItem,
  putItem,
  stripDynamoDBFields,
  removeNullProperties,
} from "../utils";

interface BrandingItem extends DynamoDBBaseItem {
  tenant_id: string;
  colors?: string; // JSON string
  favicon_url?: string;
  logo_url?: string;
  powered_by_logo_url?: string;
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

      // Fetch existing item to preserve created_at
      const existing = await getItem<BrandingItem>(
        ctx,
        brandingKeys.pk(tenantId),
        brandingKeys.sk(),
      );

      // `set` receives a partial update (PATCH passes only the fields that
      // were sent), matching the SQL adapters: keep stored values for every
      // field the input omits instead of overwriting the whole item.
      const updates: Partial<BrandingItem> = Object.fromEntries(
        Object.entries({
          colors: branding.colors ? JSON.stringify(branding.colors) : undefined,
          favicon_url: branding.favicon_url,
          logo_url: branding.logo_url,
          powered_by_logo_url: branding.powered_by_logo_url,
          font: branding.font ? JSON.stringify(branding.font) : undefined,
          terms_url: branding.terms_url,
          privacy_url: branding.privacy_url,
          dark_mode: branding.dark_mode,
          dark_mode_toggle: branding.dark_mode_toggle,
        }).filter(([, value]) => value !== undefined),
      );

      const item: BrandingItem = {
        ...existing,
        ...updates,
        PK: brandingKeys.pk(tenantId),
        SK: brandingKeys.sk(),
        entityType: "BRANDING",
        tenant_id: tenantId,
        created_at: existing?.created_at || now,
        updated_at: now,
      };

      await putItem(ctx, item);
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
