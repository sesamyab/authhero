import { Context } from "hono";
import { BRAND_ASSETS } from "../assets/brand-assets";

/**
 * Where the AuthHero default brand assets are served (below the app root).
 * The neutral /assets prefix is shared with tenant uploads and is not tied to
 * a login version, so the paths survive the removal of /u.
 */
export const AUTHHERO_LOGO_PATH = "/assets/brand/authhero-logo.svg";
export const AUTHHERO_FAVICON_PATH = "/assets/brand/authhero-favicon.svg";
export const AUTHHERO_FONT_CSS_PATH = "/assets/fonts/familjen-grotesk.css";
export const AUTHHERO_POWERED_BY_PATH = "/assets/brand/authhero-powered-by.svg";
export const AUTHHERO_POWERED_BY_DARK_PATH =
  "/assets/brand/authhero-powered-by-dark.svg";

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
 * Serves the built-in AuthHero logo, favicon, powered-by mark and font (`/assets/brand/*`,
 * `/assets/fonts/*`). The same files ship in `dist/assets/assets/` for
 * deployments that serve `dist/assets` as static assets in front of the worker.
 */
export function brandAssetHandler(ctx: Context) {
  // Path below the /assets mount, e.g. /brand/authhero-logo.svg.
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
