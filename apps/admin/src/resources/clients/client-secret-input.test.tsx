import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { RecordContextProvider } from "ra-core";
import type { ReactNode } from "react";
import {
  ClientSecretInput,
  HIDDEN_SECRET_HELPER_TEXT,
  isClientSecretHidden,
} from "./client-secret-input";

vi.mock("@/components/admin", async () => {
  const { useFormContext } = await import("react-hook-form");
  return {
    TextInput: ({
      source,
      placeholder,
      helperText,
    }: {
      source: string;
      placeholder?: string;
      helperText?: ReactNode;
    }) => {
      const { register } = useFormContext();
      return (
        <div>
          <input
            data-testid="secret"
            placeholder={placeholder}
            {...register(source)}
          />
          {helperText ? <p>{helperText}</p> : null}
        </div>
      );
    },
  };
});

function Harness({
  record,
  children,
}: {
  record: Record<string, unknown>;
  children: ReactNode;
}) {
  const form = useForm<Record<string, unknown>>({ defaultValues: record });
  return (
    <RecordContextProvider value={{ id: "c1", ...record }}>
      <FormProvider {...form}>{children}</FormProvider>
    </RecordContextProvider>
  );
}

afterEach(cleanup);

describe("isClientSecretHidden", () => {
  it("is true when the loaded client carries no secret", () => {
    expect(isClientSecretHidden({})).toBe(true);
    expect(isClientSecretHidden({ client_secret: "" })).toBe(true);
    expect(isClientSecretHidden({ client_secret: "abc" })).toBe(false);
    expect(isClientSecretHidden(undefined)).toBe(false);
  });
});

describe("ClientSecretInput", () => {
  it("says the secret is hidden when the API left it out", () => {
    render(
      <Harness record={{ name: "app" }}>
        <ClientSecretInput />
      </Harness>,
    );
    expect(screen.getByText(HIDDEN_SECRET_HELPER_TEXT)).toBeTruthy();
    const input = screen.getByTestId("secret");
    expect(input.getAttribute("placeholder")).toBe("Hidden");
    expect(input).toHaveProperty("value", "");
  });

  it("shows the secret when the API returned it", () => {
    render(
      <Harness record={{ name: "app", client_secret: "abc" }}>
        <ClientSecretInput />
      </Harness>,
    );
    expect(screen.queryByText(HIDDEN_SECRET_HELPER_TEXT)).toBeNull();
    expect(screen.getByTestId("secret")).toHaveProperty("value", "abc");
  });
});
