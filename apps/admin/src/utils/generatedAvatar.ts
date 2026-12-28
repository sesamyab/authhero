/**
 * AuthHero gives users without a picture of their own a generated
 * `/avatars/<initials>.svg?bg=<color>` URL. Returns the initials of such a URL,
 * or undefined for any other picture.
 */
export function getGeneratedAvatarInitials(
  picture: string | undefined,
): string | undefined {
  const match = picture?.match(/\/avatars\/([^/?#]+)\.svg\?bg=[0-9a-f]{6}$/i);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}
