/**
 * The one rule for group names, used by every write path: the Management API
 * (through `groupNameSchema`), SCIM `displayName` (create, PUT, PATCH) and
 * directory sync, which allows {@link SYNCED_GROUP_NAME_MAX_LENGTH}.
 *
 * Auth0 allows 1–128 printable ASCII characters. AuthHero allows any printable
 * Unicode, so a SCIM client can provision "Säljare", "営業" or "🚀 Launch". A
 * group named that way cannot be moved to Auth0 as it is.
 *
 * - Length is 1–128 code points, the unit MySQL's `varchar(128)` and JSON
 *   Schema's `maxLength` count. JavaScript's `length` counts UTF-16 units, so
 *   an emoji counts as one here, not two.
 * - Rejected: control characters (Cc, including tab and line breaks), the line
 *   and paragraph separators (Zl, Zp), unpaired surrogates (Cs), and format
 *   characters (Cf). Cf holds the bidi overrides and isolates, which can make
 *   a name display in a different order than it is stored, and invisible
 *   characters such as the zero-width space, soft hyphen and byte-order mark,
 *   which make two names look the same.
 * - Allowed among the format characters: the zero-width non-joiner and joiner
 *   (U+200C, U+200D), which scripts such as Persian and Hindi and emoji
 *   sequences need, and the tag characters (U+E0020–U+E007F) of emoji
 *   subdivision flags.
 *
 * Names are stored and returned exactly as sent and compared exactly: no case
 * folding, trimming or Unicode normalization. "ä" (U+00E4) and "a" followed by
 * U+0308 are two different names. A SCIM client compares the `displayName` it
 * reads back with the one it sent, so rewriting it would make the client see
 * a change on every sync.
 *
 * Every name valid under the Auth0 rule is valid under this one.
 */
export const GROUP_NAME_MAX_LENGTH = 128;

/**
 * Longest name of a group that a directory sync creates. Auth0's
 * `synchronized-groups` allows 150 characters. The group keeps the name it
 * has in the directory, where nobody may be able to shorten it.
 */
export const SYNCED_GROUP_NAME_MAX_LENGTH = 150;

const GROUP_NAME_CHARACTERS =
  /^(?:[\u200C\u200D\u{E0020}-\u{E007F}]|[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}])*$/u;

const lengthMessage = (max: number) => `must be 1–${max} characters`;

export const GROUP_NAME_LENGTH_MESSAGE = lengthMessage(GROUP_NAME_MAX_LENGTH);

export const GROUP_NAME_CHARACTERS_MESSAGE =
  "must not contain control characters, line breaks, bidi controls, invisible formatting characters or unpaired surrogates";

/** Length in Unicode code points (a lone surrogate counts as one). */
export function groupNameLength(name: string): number {
  let length = 0;
  for (let i = 0; i < name.length; i++) {
    const unit = name.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = name.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    length++;
  }
  return length;
}

/**
 * Why `name` is not a valid group name, as a fragment to follow the field
 * name ("displayName must be …"), or `undefined` when it is valid.
 */
export function groupNameError(
  name: string,
  maxLength = GROUP_NAME_MAX_LENGTH,
): string | undefined {
  const length = groupNameLength(name);
  if (length < 1 || length > maxLength) {
    return lengthMessage(maxLength);
  }
  if (!GROUP_NAME_CHARACTERS.test(name)) {
    return GROUP_NAME_CHARACTERS_MESSAGE;
  }
  return undefined;
}
