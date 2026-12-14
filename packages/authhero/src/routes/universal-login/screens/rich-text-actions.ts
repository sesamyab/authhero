/**
 * Action buttons inside RICH_TEXT content.
 *
 * The widget renders RICH_TEXT inside each node's own shadow root, outside the
 * widget's `<form>`, so a `<button type="submit">` in rich text submits nothing
 * and a script that looks for it from the widget's shadow root finds nothing.
 *
 * Instead, a button carries the fields it submits as `data-form-*` attributes
 * (built with `richTextActionAttrs`), and the page includes
 * `RICH_TEXT_ACTION_SCRIPT`. The script catches the click from the document
 * (clicks are composed), writes the fields as hidden inputs on the widget's
 * form and requests a submit, so the widget posts them through its own
 * pipeline and renders the screen the server answers with.
 */

import { escapeHtml } from "../sanitization-utils";

export interface RichTextActionOptions {
  /** Ask for a value with `window.prompt` and submit it as `field`. */
  prompt?: { text: string; field: string; defaultValue?: string };
}

/**
 * The attributes for a rich-text button that submits `fields` (e.g.
 * `{ action: "remove_passkey", passkey_id: "…" }`). Field names must be
 * lowercase, as HTML attribute names are.
 */
export function richTextActionAttrs(
  fields: Record<string, string>,
  options: RichTextActionOptions = {},
): string {
  const attrs = ['type="button"', "data-form-submit"];
  for (const [name, value] of Object.entries(fields)) {
    if (!/^[a-z0-9_-]+$/.test(name)) {
      throw new Error(`Invalid rich text action field name: ${name}`);
    }
    attrs.push(`data-form-field-${name}="${escapeHtml(value)}"`);
  }
  if (options.prompt) {
    attrs.push(
      `data-form-prompt="${escapeHtml(options.prompt.text)}"`,
      `data-form-prompt-field="${escapeHtml(options.prompt.field)}"`,
      `data-form-prompt-default="${escapeHtml(options.prompt.defaultValue ?? "")}"`,
    );
  }
  return attrs.join(" ");
}

/**
 * Delegated click handler for `richTextActionAttrs` buttons. Safe to include
 * more than once: it installs a single listener.
 *
 * The widget reads hidden inputs synchronously when the submit event fires,
 * so the inputs are removed again right after the submit is requested. A
 * double click is absorbed by the widget, which ignores a submit while one is
 * in flight.
 */
export const RICH_TEXT_ACTION_SCRIPT = `(function(){
if(window.__authheroRichTextActions)return;window.__authheroRichTextActions=true;
document.addEventListener('click',function(e){
var path=e.composedPath?e.composedPath():[];var btn=null;
for(var i=0;i<path.length;i++){var el=path[i];if(el&&el.hasAttribute&&el.hasAttribute('data-form-submit')){btn=el;break}}
if(!btn)return;e.preventDefault();
var w=document.querySelector('authhero-widget');var f=w&&w.shadowRoot&&w.shadowRoot.querySelector('form');if(!f)return;
var fields={};
for(var j=0;j<btn.attributes.length;j++){var a=btn.attributes[j];if(a.name.indexOf('data-form-field-')===0)fields[a.name.slice(16)]=a.value}
var promptText=btn.getAttribute('data-form-prompt');
if(promptText!==null){var v=window.prompt(promptText,btn.getAttribute('data-form-prompt-default')||'');if(v===null)return;fields[btn.getAttribute('data-form-prompt-field')]=v}
var inputs=[];
Object.keys(fields).forEach(function(k){var input=document.createElement('input');input.type='hidden';input.name=k;input.value=fields[k];f.appendChild(input);inputs.push(input)});
try{if(f.requestSubmit)f.requestSubmit();else f.submit()}finally{inputs.forEach(function(input){input.remove()})}
});
})()`;
