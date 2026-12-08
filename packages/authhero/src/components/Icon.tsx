import cn from "classnames";

type IconSizes = "small" | "medium" | "large";

type Props = {
  name: string;
  size?: IconSizes;
  // still need to call prop className because class is a reserved keyword
  className?: string;
};

const getTailwindSize = (size: IconSizes | undefined) => {
  if (size === "small") return "text-base";
  if (size === "medium") return "text-2xl";
  if (size === "large") return "text-3xl";

  return "";
};

// Inline SVG paths on a 24x24 grid, stroked with currentColor. The icons are
// sized in `em`, so the text-* classes callers pass still set their size.
const ICONS: Record<string, string[]> = {
  "arrow-right": ["M5 12h14", "M13 6l6 6-6 6"],
  "arrow-left": ["M19 12H5", "M11 6l-6 6 6 6"],
  "arrow-up": ["M12 19V5", "M6 11l6-6 6 6"],
  "arrow-down": ["M12 5v14", "M6 13l6 6 6-6"],
  info: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20", "M12 16v-5", "M12 8h.01"],
  "info-bubble": [
    "M6 3h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4V5a2 2 0 0 1 2-2",
    "M12 13v-3",
    "M12 7h.01",
  ],
  "spinner-circle": ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20"],
  "spinner-inner": ["M12 2a10 10 0 0 1 10 10"],
};

const Icon = ({ name, size, className = "" }: Props) => {
  const paths = ICONS[name];
  if (!paths) return null;

  const tailwindSize = getTailwindSize(size);
  const isSpinner = name.startsWith("spinner-");

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      stroke-width={isSpinner ? "3" : "2"}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      className={cn("inline-block shrink-0", className, tailwindSize)}
    >
      {paths.map((d) => (
        <path d={d} />
      ))}
    </svg>
  );
};

export default Icon;
