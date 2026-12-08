import { Branding } from "@authhero/adapter-interfaces";

/**
 * Whether users may switch light/dark mode. Dark mode is off by default: with
 * `dark_mode` unset the page is light and the switch is hidden. Turning dark
 * mode on (`dark_mode` "auto", "light" or "dark") shows the switch unless
 * `dark_mode_toggle` is false.
 */
export function isDarkModeToggleEnabled(
  branding: Pick<Branding, "dark_mode" | "dark_mode_toggle"> | null | undefined,
): boolean {
  return !!branding?.dark_mode && branding.dark_mode_toggle !== false;
}
