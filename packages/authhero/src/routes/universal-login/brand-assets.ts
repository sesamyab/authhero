import { Context } from "hono";
import { BRAND_ASSETS } from "../../assets/brand-assets";

/** Where the AuthHero default brand assets are served (below the app root). */
export const AUTHHERO_LOGO_PATH = "/u/brand/authhero-logo.svg";
export const AUTHHERO_FAVICON_PATH = "/u/brand/authhero-favicon.svg";
export const AUTHHERO_FONT_CSS_PATH = "/u/fonts/familjen-grotesk.css";

const decoded = new Map<string, ArrayBuffer>();

function bytesOf(path: string, base64: string): ArrayBuffer {
  let buffer = decoded.get(path);
  if (!buffer) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    buffer = bytes.buffer;
    decoded.set(path, buffer);
  }
  return buffer;
}

/**
 * Serves the built-in AuthHero logo, favicon and font (`/u/brand/*`,
 * `/u/fonts/*`). The same files ship in `dist/assets/u/` for deployments that
 * serve static assets in front of the worker.
 */
export function brandAssetHandler(ctx: Context) {
  // Path below the /u mount, e.g. /brand/authhero-logo.svg.
  const path = ctx.req.path.replace(/^.*?(\/(?:brand|fonts)\/)/, "$1");
  const asset = BRAND_ASSETS[path];
  if (!asset) return ctx.notFound();
  return new Response(bytesOf(path, asset.base64), {
    headers: {
      "content-type": asset.contentType,
      "cache-control": "public, max-age=86400",
      // The admin preview loads the font from another origin.
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    },
  });
}
