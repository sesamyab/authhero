/**
 * MySQL counts a varchar in characters (code points), JavaScript in UTF-16
 * units: an emoji is one character there and has `length` 2 here. Everything
 * in this file counts code points and never splits a surrogate pair.
 */

const ELLIPSIS = "…";
/** Nesting below this is only kept when it fits as a whole. */
const MAX_DEPTH = 20;

export function characterLength(value: string): number {
  let length = 0;
  for (const _ of value) length++;
  return length;
}

function fits(value: string, max: number): boolean {
  // Never more code points than UTF-16 units, so most values need no count.
  return value.length <= max || characterLength(value) <= max;
}

/** The first `max` characters of `value`. */
export function fitText(value: string, max: number): string {
  if (value.length <= max) return value;
  let count = 0;
  let end = 0;
  for (const character of value) {
    if (count === max) return value.slice(0, end);
    count++;
    end += character.length;
  }
  return value;
}

/**
 * Like `fitText`, for space-separated values: one that doesn't fit completely
 * is dropped, also when it is the only one.
 */
export function fitWords(value: string, max: number): string {
  const text = fitText(value, max);
  if (text === value || value[text.length] === " ") return text;
  return text.slice(0, Math.max(text.lastIndexOf(" "), 0));
}

/**
 * Serializes `value` to valid JSON of at most `max` characters. When it is too
 * long, the space is shared: small entries are kept whole and the large ones
 * split what is left, so one long body doesn't push out the other fields. Long
 * strings end with "…"; what doesn't fit at all is left out.
 */
export function fitJson(value: unknown, max: number): string | undefined {
  const json = JSON.stringify(value);
  if (json === undefined || fits(json, max)) return json;
  // Parsed again, so that only plain JSON values are left (toJSON, undefined).
  return shorten(JSON.parse(json), json, max, 0);
}

function shorten(
  value: unknown,
  json: string,
  max: number,
  depth: number,
): string | undefined {
  if (fits(json, max)) return json;
  if (typeof value === "string") return shortenString(value, max);
  if (value === null || typeof value !== "object") return undefined;
  if (max < 2 || depth >= MAX_DEPTH) return undefined;

  const isArray = Array.isArray(value);
  const entries = Object.entries(value).map(([key, child], index) => {
    const childJson = JSON.stringify(child);
    const prefix = isArray ? "" : `${JSON.stringify(key)}:`;
    // The comma is counted for every entry; the last one doesn't have it.
    const overhead = characterLength(prefix) + 1;
    const size = overhead + characterLength(childJson);
    return { index, child, childJson, prefix, overhead, size };
  });

  const parts: string[] = [];
  let left = max - 1; // The two brackets, minus the comma that isn't there.
  let remaining = entries.length;
  for (const entry of [...entries].sort((a, b) => a.size - b.size)) {
    const share = Math.floor(left / remaining--);
    const fitted = shorten(
      entry.child,
      entry.childJson,
      share - entry.overhead,
      depth + 1,
    );
    if (fitted === undefined) continue;
    parts[entry.index] = entry.prefix + fitted;
    left -= entry.overhead + characterLength(fitted);
  }

  // Skips the holes of dropped entries and restores the original order.
  const kept = parts.filter((part) => part !== undefined).join(",");
  return isArray ? `[${kept}]` : `{${kept}}`;
}

function shortenString(value: string, max: number): string | undefined {
  let left = max - 3; // Two quotes and the ellipsis.
  if (left < 1) return undefined;
  let text = "";
  for (const character of value) {
    // Escapes take more than one character: \n, \", \u0000.
    left -= characterLength(JSON.stringify(character)) - 2;
    if (left < 0) break;
    text += character;
  }
  return JSON.stringify(text + ELLIPSIS);
}
