import { useEffect, useState } from "react";
import { useTheme } from "@/components/admin/use-theme";

type MonacoTheme = "vs" | "vs-dark";

function resolveMonacoTheme(themeMode: string | undefined): MonacoTheme {
  if (themeMode === "dark") return "vs-dark";
  if (themeMode === "light") return "vs";
  if (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "vs-dark";
  }
  return "vs";
}

/** The Monaco theme matching the admin's light/dark mode, following the OS
 *  while the admin is set to "system". */
export function useMonacoTheme(): MonacoTheme {
  const { theme } = useTheme();
  const [monacoTheme, setMonacoTheme] = useState<MonacoTheme>(() =>
    resolveMonacoTheme(theme),
  );

  useEffect(() => {
    if (theme === "system" || theme === undefined) {
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      const update = () => setMonacoTheme(media.matches ? "vs-dark" : "vs");
      update();
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    setMonacoTheme(resolveMonacoTheme(theme));
  }, [theme]);

  return monacoTheme;
}

/** Editor options shared by the admin's code editors. */
export const EDITOR_OPTIONS = {
  minimap: { enabled: false },
  fontSize: 13,
  lineNumbers: "on",
  scrollBeyondLastLine: false,
  automaticLayout: true,
  tabSize: 2,
  wordWrap: "on",
  padding: { top: 8, bottom: 8 },
} as const;

// Monaco's line height at fontSize 13, and the top plus bottom padding.
const LINE_HEIGHT = 19;
const PADDING = 16;

/**
 * An editor height that fits `text` plus `extraLines`, within `min` and
 * `max`, so short content doesn't leave a tall empty editor and long content
 * scrolls inside it.
 */
export function fitEditorHeight(
  text: string,
  {
    min,
    max,
    extraLines = 0,
  }: { min: number; max: number; extraLines?: number },
): number {
  const lines = text.split("\n").length + extraLines;
  return Math.min(Math.max(lines * LINE_HEIGHT + PADDING, min), max);
}
