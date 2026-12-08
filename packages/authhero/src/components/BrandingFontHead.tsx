import { resolveFontHead } from "@authhero/widget/page-chrome";
import { DEFAULT_BRANDING } from "../constants/defaultBranding";

/**
 * `<head>` markup for the page font (`resolveCustomFontUrl`): a stylesheet,
 * or an inline `@font-face` when the URL is a font file. Either registers
 * the "ulp-font" family the page CSS lists first. The built-in font also
 * preloads its main file.
 */
export function BrandingFontHead({ url }: { url?: string }) {
  const head = resolveFontHead(url);
  if (!head) return null;
  return (
    <>
      {url === DEFAULT_BRANDING.font?.url && (
        <link
          rel="preload"
          href="/assets/fonts/familjen-grotesk-latin-wght-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      )}
      {head.kind === "font-face" ? (
        <style dangerouslySetInnerHTML={{ __html: head.css }} />
      ) : (
        // `head.href` is HTML-escaped for string templates; JSX escapes the
        // attribute itself, so the validated raw URL goes in.
        <link rel="stylesheet" href={url} />
      )}
    </>
  );
}
