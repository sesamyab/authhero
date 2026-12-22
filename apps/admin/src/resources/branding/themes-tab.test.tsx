import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { FormProvider, useForm, useFormContext } from "react-hook-form";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ThemesTab } from "./themes-tab";
import { THEME_PRESETS } from "./themePresets";

const confirmMock = vi.fn(async () => true);
vi.mock("@/components/useConfirm", () => ({
  useConfirm: () => ({ confirm: confirmMock, confirmDialog: null }),
}));
// Radix Select needs pointer APIs jsdom lacks; a native select stands in.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <select
      aria-label="Color preset"
      value={value}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

vi.mock("./color-input", () => ({
  ColorInput: ({ source }: { source: string }) => {
    const { register } = useFormContext();
    return <input data-testid={source} {...register(source)} />;
  },
}));
vi.mock("./asset-url-input", () => ({
  AssetUrlInput: ({ source }: { source: string }) => {
    const { register } = useFormContext();
    return <input data-testid={source} {...register(source)} />;
  },
}));
vi.mock("./themes-raw", () => ({ ThemesRawEditor: () => null }));
vi.mock("./unit-input", () => ({
  UnitInput: ({
    source,
    boldSource,
  }: {
    source: string;
    boldSource?: string;
  }) => (
    <>
      <input data-testid={source} />
      {boldSource && <input data-testid={boldSource} />}
    </>
  ),
}));
vi.mock("@/components/admin", () => {
  const Stub = ({ source }: { source: string }) => (
    <input data-testid={source} />
  );
  return {
    TextInput: Stub,
    NumberInput: Stub,
    BooleanInput: Stub,
    SelectInput: Stub,
  };
});

const light = {
  primary_button: "#7D68F4",
  widget_background: "#FFFFFF",
  body_text: "#000000",
  links_focused_components: "#7D68F4",
  widget_border: "#8E8CA0",
  error: "#FC5A5A",
  base_focus_color: "#7D68F4",
  primary_button_label: "#FFFFFF",
  header: "#000000",
  input_background: "#FFFFFF",
  input_border: "#8E8CA0",
  input_filled_text: "#000000",
  secondary_button_border: "#8E8CA0",
  secondary_button_label: "#000000",
  base_hover_color: "#123456",
};

let form: ReturnType<typeof useForm>;
let search = "";
function Location() {
  search = useLocation().search;
  return null;
}
function Harness({
  onSchemeChange,
  readOnly,
  colors = light,
}: {
  onSchemeChange?: (s: "light" | "dark") => void;
  readOnly?: boolean;
  colors?: Record<string, string>;
}) {
  form = useForm<Record<string, unknown>>({
    defaultValues: { themes: { colors: { ...colors } } },
  });
  return (
    <MemoryRouter>
      <Location />
      <FormProvider {...form}>
        <ThemesTab onSchemeChange={onSchemeChange} readOnly={readOnly} />
      </FormProvider>
    </MemoryRouter>
  );
}
afterEach(cleanup);

const group = (id: string) =>
  document.querySelector<HTMLElement>(`[data-group="${id}"]`)!;

describe("ThemesTab grouping", () => {
  it("groups fields by what they affect, in order", () => {
    render(<Harness />);
    const groups = [...document.querySelectorAll("[data-group]")].map((el) =>
      el.getAttribute("data-group"),
    );
    expect(groups).toEqual([
      "presets",
      "colors",
      "page",
      "widget",
      "controls",
      "typography",
      "auth0-compat",
    ]);

    const has = (id: string, source: string) =>
      expect(within(group(id)).getByTestId(source)).toBeTruthy();
    has("page", "themes.page_background.background_color");
    has("page", "themes.page_background.page_layout");
    has("page", "themes.widget.logo_url");
    has("widget", "themes.colors.widget_background");
    has("widget", "themes.colors.widget_border");
    has("widget", "themes.borders.widget_corner_radius");
    has("widget", "themes.borders.show_widget_shadow");
    has("controls", "themes.borders.buttons_style");
    has("controls", "themes.borders.input_border_radius");
    has("controls", "themes.borders.button_border_weight");
    has("typography", "themes.fonts.font_url");
    has("typography", "themes.fonts.title.size");
    has("typography", "themes.fonts.links_style");
    has("auth0-compat", "themes.widget.header_text_alignment");
  });

  it("shows light and dark values side by side", () => {
    render(<Harness />);
    expect(screen.getByTestId("themes.colors.primary_button")).toBeTruthy();
    expect(
      screen.getByTestId("themes.colors_dark.primary_button"),
    ).toBeTruthy();
    const page = within(group("page"));
    expect(page.getByTestId("themes.widget.logo_url_dark")).toBeTruthy();
    expect(
      page.getByTestId("themes.page_background.background_color_dark"),
    ).toBeTruthy();
  });

  it("keeps the Auth0 compatibility fields last and collapsed, but mounted", () => {
    render(<Harness />);
    const toggle = screen.getByRole("button", { name: "Auth0 compatibility" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById("theme-auth0-compat")!;
    expect(body.className).toContain("hidden");
    expect(
      within(body).getByTestId("themes.widget.social_buttons_layout"),
    ).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.className).not.toContain("hidden");
  });

  it("links the page group to the Universal Login template", () => {
    render(<Harness />);
    expect(
      within(group("page")).queryByTestId(
        "themes.page_background.logo_placement",
      ),
    ).toBeNull();
    fireEvent.click(
      within(group("page")).getByText("Universal Login template"),
    );
    expect(search).toBe("?tab=universal-login");
  });

  it("reports the scheme of the focused field, so the preview can follow", () => {
    const onChange = vi.fn();
    render(<Harness onSchemeChange={onChange} />);
    fireEvent.focus(screen.getByTestId("themes.colors_dark.primary_button"));
    expect(onChange).toHaveBeenLastCalledWith("dark");
    fireEvent.focus(screen.getByTestId("themes.colors.primary_button"));
    expect(onChange).toHaveBeenLastCalledWith("light");
  });
});

describe("ThemesTab colors", () => {
  it("derived colours follow the core, but a customised one is left alone", () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId("themes.colors.primary_button"), {
      target: { value: "#112233" },
    });
    expect(form.getValues("themes.colors.base_focus_color")).toBe("#112233");
    // hover was customised (not equal to the old derived value)
    expect(form.getValues("themes.colors.base_hover_color")).toBe("#123456");
  });

  it("never writes dark values from light edits, and has no generator", () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId("themes.colors.primary_button"), {
      target: { value: "#112233" },
    });
    expect(
      Object.values(form.getValues("themes.colors_dark") ?? {}).filter(Boolean),
    ).toEqual([]);
    expect(screen.queryByText(/Generate/)).toBeNull();
    expect(screen.getByText(/not your light colors/)).toBeTruthy();
  });

  it("survives setting and clearing a theme logo (stable hook order)", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Harness />);
    const logo = screen.getByTestId("themes.widget.logo_url");
    fireEvent.change(logo, { target: { value: "https://example.com/l.svg" } });
    fireEvent.change(logo, { target: { value: "" } });
    expect(screen.getByTestId("themes.widget.logo_url_dark")).toBeTruthy();
    expect(
      errors.mock.calls.some((c) => String(c[0]).includes("order of Hooks")),
    ).toBe(false);
    errors.mockRestore();
  });

  it("resets one group of dark colours to their defaults", () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId("themes.colors_dark.primary_button"), {
      target: { value: "#FF0000" },
    });
    fireEvent.change(screen.getByTestId("themes.colors_dark.icons"), {
      target: { value: "#00FF00" },
    });
    fireEvent.change(screen.getByTestId("themes.colors_dark.input_border"), {
      target: { value: "#0000FF" },
    });
    fireEvent.click(screen.getByLabelText("Reset general dark colors"));
    expect(form.getValues("themes.colors_dark.primary_button")).toBe("");
    expect(form.getValues("themes.colors_dark.icons")).toBe("");
    // Another group's override is left alone.
    expect(form.getValues("themes.colors_dark.input_border")).toBe("#0000FF");
  });
});

describe("ThemesTab read-only", () => {
  it("disables every field of an inherited theme", () => {
    render(<Harness readOnly />);
    const fieldset = screen.getByRole("group", {
      name: "Inherited theme (read-only)",
    }) as HTMLFieldSetElement;
    expect(fieldset.disabled).toBe(true);
    const input = fieldset.querySelector<HTMLInputElement>(
      'input[name="themes.colors.primary_button"], input',
    )!;
    expect(input.matches(":disabled")).toBe(true);
  });

  it("still opens the Auth0 compatibility section", () => {
    render(<Harness readOnly />);
    const toggle = screen.getByRole("button", { name: "Auth0 compatibility" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById("theme-auth0-compat")!.className,
    ).not.toContain("hidden");
  });

  it("leaves the fields editable otherwise", () => {
    render(<Harness />);
    expect(document.querySelector("fieldset")?.disabled).toBe(false);
  });
});

describe("ThemesTab color presets", () => {
  const picker = () =>
    screen.getByRole("combobox", { name: "Color preset" }) as HTMLSelectElement;

  it("fills the light, dark and page colors after confirming", async () => {
    confirmMock.mockClear();
    render(<Harness />);
    const ocean = THEME_PRESETS.find((p) => p.id === "ocean")!;
    fireEvent.change(picker(), { target: { value: "ocean" } });
    await vi.waitFor(() =>
      expect(form.getValues("themes.colors.primary_button")).toBe(
        ocean.colors.primary_button,
      ),
    );
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(form.getValues("themes.colors.base_hover_color")).toBe(
      ocean.colors.base_hover_color,
    );
    expect(form.getValues("themes.colors_dark.primary_button")).toBe(
      ocean.colors_dark.primary_button,
    );
    expect(form.getValues("themes.page_background.background_color")).toBe(
      ocean.background_color,
    );
    expect(form.getValues("themes.page_background.background_color_dark")).toBe(
      ocean.background_color_dark,
    );
    await vi.waitFor(() => expect(picker().value).toBe("ocean"));
  });

  it("switches between presets without asking", async () => {
    render(<Harness />);
    fireEvent.change(picker(), { target: { value: "ocean" } });
    await vi.waitFor(() => expect(picker().value).toBe("ocean"));
    confirmMock.mockClear();
    fireEvent.change(picker(), { target: { value: "indigo" } });
    await vi.waitFor(() => expect(picker().value).toBe("indigo"));
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("leaves the colors alone when the replace is cancelled", async () => {
    confirmMock.mockResolvedValueOnce(false);
    render(<Harness />);
    fireEvent.change(picker(), { target: { value: "ocean" } });
    await vi.waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(form.getValues("themes.colors.primary_button")).toBe(
      light.primary_button,
    );
  });

  it("keeps the preset's own borders when they equal the old derived ones", async () => {
    // The old widget border derives an input border equal to AuthHero's
    // explicit one; the core change must not re-derive it.
    const authhero = THEME_PRESETS.find((p) => p.id === "default")!;
    render(
      <Harness
        colors={{
          ...light,
          widget_border: authhero.colors.input_border!,
          input_border: authhero.colors.input_border!,
          secondary_button_border: authhero.colors.input_border!,
        }}
      />,
    );
    fireEvent.change(picker(), { target: { value: "default" } });
    await vi.waitFor(() => expect(picker().value).toBe("default"));
    expect(form.getValues("themes.colors.input_border")).toBe(
      authhero.colors.input_border,
    );
    expect(form.getValues("themes.colors.secondary_button_border")).toBe(
      authhero.colors.secondary_button_border,
    );
  });

  it("still re-derives dependents on a manual edit after a preset", async () => {
    render(<Harness />);
    fireEvent.change(picker(), { target: { value: "ocean" } });
    await vi.waitFor(() => expect(picker().value).toBe("ocean"));
    form.setValue("themes.colors.primary_button", "#000000");
    await vi.waitFor(() =>
      expect(form.getValues("themes.colors.base_focus_color")).toBe("#000000"),
    );
  });

  it("is disabled for an inherited theme", () => {
    render(<Harness readOnly />);
    expect(picker().disabled).toBe(true);
  });
});
