import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RecordContextProvider } from "ra-core";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { applyBrandingInheritance } from "./inheritance";
import { InheritedLabel } from "./inherited-field";

afterEach(cleanup);

/** A child that inherits `auto` with the theme switch on from main. */
function record(own: Record<string, unknown>) {
  return applyBrandingInheritance(
    { id: "branding", ...own },
    {
      control_plane_tenant_id: "main",
      inherited: {
        branding: { dark_mode: "auto", dark_mode_toggle: true },
        theme: null,
        universal_login_template: null,
      },
      own: { branding: true, theme: false, universal_login_template: false },
    },
  );
}

function Values() {
  const [mode, toggle] = useWatch({ name: ["dark_mode", "dark_mode_toggle"] });
  return <output>{JSON.stringify({ mode, toggle })}</output>;
}

function Harness({ own }: { own: Record<string, unknown> }) {
  const data = record(own);
  const form = useForm({ defaultValues: data });
  return (
    <RecordContextProvider value={data}>
      <FormProvider {...form}>
        <InheritedLabel source="dark_mode">Color scheme</InheritedLabel>
        <Values />
      </FormProvider>
    </RecordContextProvider>
  );
}

describe("Color scheme label", () => {
  it("is Overridden when only the theme switch differs, and Reset restores both", () => {
    render(<Harness own={{ dark_mode: "auto", dark_mode_toggle: false }} />);
    expect(screen.getByText("Overridden")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    expect(screen.getByText("Inherited")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      JSON.stringify({ mode: "auto", toggle: true }),
    );
  });

  it("is Inherited when the scheme and switch match", () => {
    render(<Harness own={{}} />);
    expect(screen.getByText("Inherited")).toBeTruthy();
  });
});
