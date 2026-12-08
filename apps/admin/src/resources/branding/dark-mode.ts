export type DarkModeChoice =
  | "off"
  | "auto"
  | "light"
  | "dark"
  | "always-auto"
  | "always-dark";

/**
 * The select choice for a stored `dark_mode` + `dark_mode_toggle`. A locked
 * light scheme never shows dark, so it is Off (tenants moved to /u2 get it).
 */
export function darkModeChoice(
  darkMode: string | null | undefined,
  toggle: boolean | null | undefined,
): DarkModeChoice {
  if (darkMode !== "auto" && darkMode !== "light" && darkMode !== "dark") {
    return "off";
  }
  if (toggle === false) {
    return darkMode === "light" ? "off" : `always-${darkMode}`;
  }
  return darkMode;
}
