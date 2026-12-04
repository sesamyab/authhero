/**
 * Universal Login template presets offered in the admin template library.
 *
 * Every preset is composed from AuthHero's own Liquid tags only — no free
 * HTML, no `<style>` and no hardcoded text — so the look follows the tenant's
 * theme and language. Names describe the layout, never a brand.
 *
 * `standard` mirrors the server's `DEFAULT_UNIVERSAL_LOGIN_TEMPLATE`.
 */

export interface TemplatePreset {
  id: string;
  name: string;
  body: string;
}

const FOOTER = `{% authhero:bar position="bottom" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}`;

export const STANDARD_TEMPLATE = `{% auth0:widget %}
${FOOTER}
`;

export const TEMPLATE_PRESETS: TemplatePreset[] = [
  {
    id: "standard",
    name: "Standard",
    body: STANDARD_TEMPLATE,
  },
  {
    id: "flat-header",
    name: "Flat with header",
    body: `{% authhero:bar position="top" %}
  {% authhero:logo %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
{% auth0:widget surface="none" %}
{% authhero:legal variant="sentence" %}
{% authhero:bar position="bottom" variant="plain" %}
  {% authhero:powered-by %}
{% endauthhero:bar %}
`,
  },
  {
    id: "flat-band",
    name: "Flat with band footer",
    body: `{% auth0:widget surface="none" %}
{% authhero:bar position="bottom" variant="band" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
`,
  },
  {
    id: "card-row-under",
    name: "Card with row underneath",
    body: `{% auth0:widget powered-by="inside" %}
{% authhero:bar position="bottom" variant="under" %}
  {% authhero:legal %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
`,
  },
  {
    id: "flat-header-controls",
    name: "Flat with header controls",
    body: `{% authhero:bar position="top" %}
  {% authhero:logo %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
{% auth0:widget surface="none" %}
{% authhero:bar position="bottom" variant="plain" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
{% endauthhero:bar %}
`,
  },
  {
    id: "card-header",
    name: "Card with header",
    body: `{% authhero:bar position="top" %}
  {% authhero:logo %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
{% auth0:widget %}
{% authhero:bar position="bottom" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
{% endauthhero:bar %}
`,
  },
  {
    id: "minimal",
    name: "Minimal",
    body: `{% auth0:widget %}
{% authhero:bar position="bottom" variant="under" %}
  {% authhero:legal %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
`,
  },
];

/** The preset whose body equals `body` (ignoring surrounding whitespace). */
export function findPreset(body: string): TemplatePreset | undefined {
  const trimmed = body.trim();
  return TEMPLATE_PRESETS.find((p) => p.body.trim() === trimmed);
}
